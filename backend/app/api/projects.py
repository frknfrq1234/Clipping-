import re
import shutil
import tempfile
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Query, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import queue, service, settings_store
from ..ai import assistant, providers
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError
from ..integrations import youtube
from ..media import ingest
from ..media.style import ClipStyle
from ..models import ChatMessage, Clip, Job, Moment, Project, Transcript, Upload, User
from ..speech import subtitles, transcribe
from ..storage import get_storage
from . import views
from .deps import DB, CurrentUser, limiter
from .files import serve
from .uploads import own as own_upload
from .uploads import upload_path

router = APIRouter(prefix="/api", tags=["projects"])


class Options(BaseModel):
    target_duration: int = Field(60, ge=10, le=180)
    clip_count: int = Field(5, ge=1, le=50)
    provider: Literal["auto", "openai", "anthropic", "both", "builtin"] | None = None
    language: str | None = Field(None, pattern=r"^[a-z]{2,3}$")
    focus: str = Field("", max_length=300)
    auto_create: bool = True
    style: ClipStyle | None = None


class NewProject(BaseModel):
    source: Literal["upload", "youtube"]
    upload_id: str | None = None
    url: str | None = Field(None, max_length=500)
    title: str = Field("", max_length=300)
    options: Options = Field(default_factory=Options)
    rights_confirmed: bool
    allow_duplicate: bool = False

    @field_validator("rights_confirmed")
    @classmethod
    def _rights(cls, v):
        if not v:
            raise ValueError("Confirm that you own this video or have permission to use it.")
        return v


def _live(db: Session, where) -> dict[str, Job]:
    return {(j.clip_id or j.project_id): j for j in db.scalars(select(Job).where(where, Job.status.in_(queue.LIVE)).order_by(Job.created_at))}


def project_view(db: Session, p: Project) -> dict:
    n = db.scalar(select(func.count()).select_from(Clip).where(Clip.project_id == p.id))
    live = db.scalar(select(Job).where(Job.project_id == p.id, Job.type == "process", Job.status.in_(queue.LIVE)))
    return views.project(p, settings_store.load(db), n, live)


def attach_upload(db: Session, user: User, p: Project, upload: Upload) -> None:
    """Check the file now, so a bad one is reported at once instead of minutes later in the queue."""
    if upload.status == "consumed":
        raise AppError("upload_used", "This upload was already used for a project.", 409)
    if upload.status != "complete":
        raise AppError("upload_incomplete", "The upload hasn't finished yet.", 409)
    path = upload_path(upload.id)
    if not path.exists():
        raise AppError("upload_expired", "This upload expired. Start again.", 410)
    cfg = settings_store.load(db)
    try:
        info = ingest.validate_video(path, cfg.max_duration_minutes)
    except AppError:
        path.unlink(missing_ok=True)
        db.delete(upload)
        db.commit()
        raise
    store = get_storage()
    work = Path(tempfile.mkdtemp(prefix="attach-", dir=get_settings().work_dir))
    try:
        ingest.make_thumbnail(path, work / "t.jpg", info)
        store.put_file(work / "t.jpg", f"projects/{p.id}/thumb.jpg", "image/jpeg")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    ext = Path(upload.filename).suffix.lower()
    size = store.put_file(path, f"projects/{p.id}/source{ext}", "application/octet-stream")
    p.source_key, p.thumb_key, p.size_bytes = f"projects/{p.id}/source{ext}", f"projects/{p.id}/thumb.jpg", size
    p.media, p.duration, p.fingerprint = info, info["duration"], upload.fingerprint
    p.steps_done = ["probe", "thumbnail"]
    upload.status = "consumed"
    db.commit()


def create_youtube_project(db: Session, user: User, url: str, options: dict, title: str = "", allow_duplicate: bool = False) -> Project:
    vid = youtube.parse_id(url)
    if not allow_duplicate and (dup := db.scalar(select(Project).where(Project.user_id == user.id, Project.youtube_id == vid, Project.status != "failed"))):
        raise AppError("duplicate_project", f"You already have a project for this video: “{dup.title}”.", 409, data={"project_id": dup.id})
    meta = youtube.metadata(vid, settings_store.get_secret(db, "youtube_api_key"))
    can_import = settings_store.load(db).youtube_import_enabled and youtube.importer_available()
    p = Project(user_id=user.id, title=title or meta["title"], source_type="youtube", source_url=meta["url"], youtube_id=vid, author=meta["author"], remote_thumbnail=meta["thumbnail"], duration=meta["duration"], status="queued" if can_import else "awaiting_source", options={**options, "import": can_import}, media={}, rights_confirmed_at=utcnow())
    if not can_import:
        p.notice = f"The video details came from YouTube, but the video itself hasn't been accessed. YouTube's terms don't allow this app to copy videos from links. {youtube.UPLOAD_HINT}"
    db.add(p)
    db.commit()
    if can_import:
        service.enqueue_process(db, p)
    return p


@router.get("/youtube/preview")
def youtube_preview(url: str, db: DB, user: CurrentUser):
    limiter.check(f"yt:{user.id}", 30, 300, "lookups")
    vid = youtube.parse_id(url)
    meta = youtube.metadata(vid, settings_store.get_secret(db, "youtube_api_key"))
    can_import = settings_store.load(db).youtube_import_enabled and youtube.importer_available()
    return {**meta, "youtube_id": vid, "can_import": can_import, "hint": None if can_import else youtube.UPLOAD_HINT}


@router.post("/projects", status_code=201)
def create_project(body: NewProject, db: DB, user: CurrentUser):
    limiter.check(f"project:{user.id}", 40, 3600, "new projects")
    opts = body.options.model_dump()
    if body.options.provider:
        providers.choose(db, user, body.options.provider)  # fail now, not in the queue
    if body.source == "youtube":
        if not body.url:
            raise AppError("invalid_url", "Paste a YouTube link.", 422)
        return project_view(db, create_youtube_project(db, user, body.url, opts, body.title.strip(), body.allow_duplicate))
    if not body.upload_id:
        raise AppError("upload_missing", "Upload a video first.", 422)
    up = own_upload(db, user, body.upload_id)
    if up.fingerprint and not body.allow_duplicate:
        dup = db.scalar(select(Project).where(Project.user_id == user.id, Project.fingerprint == up.fingerprint, Project.status != "failed"))
        if dup:
            raise AppError("duplicate_project", f"You already uploaded this file: “{dup.title}”.", 409, data={"project_id": dup.id})
    title = body.title.strip() or re.sub(r"[_\-]+", " ", Path(up.filename).stem).strip()[:300] or "Untitled video"
    p = Project(user_id=user.id, title=title, source_type="upload", options=opts, media={}, steps_done=[], rights_confirmed_at=utcnow())
    db.add(p)
    db.flush()
    try:
        attach_upload(db, user, p, up)
    except BaseException:
        db.rollback()
        if row := db.get(Project, p.id):
            db.delete(row)
            db.commit()
        raise
    service.enqueue_process(db, p)
    return project_view(db, p)


class Attach(BaseModel):
    upload_id: str


@router.post("/projects/{pid}/source")
def attach_source(pid: str, body: Attach, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    if p.source_key:
        raise AppError("already_attached", "This project already has its video file.", 409)
    attach_upload(db, user, p, own_upload(db, user, body.upload_id))
    p.notice = None
    p.options = {**p.options, "import": False}
    db.commit()
    service.enqueue_process(db, p)
    return project_view(db, p)


@router.get("/projects")
def list_projects(db: DB, user: CurrentUser, q: str = "", status: str = "", limit: int = Query(24, ge=1, le=100), offset: int = Query(0, ge=0)):
    base = select(Project).where(Project.user_id == user.id)
    if q:
        esc = re.sub(r"([\\%_])", r"\\\1", q[:100])
        base = base.where(or_(Project.title.ilike(f"%{esc}%", escape="\\"), Project.author.ilike(f"%{esc}%", escape="\\")))
    if status == "active":
        base = base.where(Project.status.in_(("queued", "processing")))
    elif status:
        base = base.where(Project.status == status)
    total = db.scalar(select(func.count()).select_from(base.subquery()))
    rows = db.scalars(base.order_by(Project.created_at.desc()).limit(limit).offset(offset)).all()
    ids = [p.id for p in rows]
    counts = dict(db.execute(select(Clip.project_id, func.count()).where(Clip.project_id.in_(ids)).group_by(Clip.project_id)).all())
    live = _live(db, Job.project_id.in_(ids) & (Job.type == "process"))
    cfg = settings_store.load(db)
    return {"total": total, "items": [views.project(p, cfg, counts.get(p.id, 0), live.get(p.id)) for p in rows]}


@router.get("/projects/{pid}")
def get_project(pid: str, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    clips = db.scalars(select(Clip).where(Clip.project_id == pid).order_by(Clip.score.desc().nulls_last(), Clip.start)).all()
    live = _live(db, (Job.project_id == pid) & (Job.type == "render"))
    moments = db.scalars(select(Moment).where(Moment.project_id == pid).order_by(Moment.score.desc())).all()
    used = {c.moment_id for c in clips}
    return {**project_view(db, p), "clips": [views.clip(c, live.get(c.id)) for c in clips], "moments": [{"id": m.id, "start": m.start, "end": m.end, "score": m.score, "category": m.category, "title": m.title, "hook": m.hook, "reason": m.reason, "provider": views.provider_label(m.provider), "used": m.id in used} for m in moments]}


class ProjectPatch(BaseModel):
    title: str = Field(min_length=1, max_length=300)


@router.patch("/projects/{pid}")
def rename(pid: str, body: ProjectPatch, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    p.title = body.title.strip() or p.title
    db.commit()
    return project_view(db, p)


@router.delete("/projects/{pid}", status_code=204)
def delete_project(pid: str, db: DB, user: CurrentUser):
    service.delete_project(db, service.get_project(db, user, pid))


@router.post("/projects/{pid}/process", status_code=202)
def reprocess(pid: str, db: DB, user: CurrentUser):
    """Start or resume. Steps that already finished are not repeated."""
    p = service.get_project(db, user, pid)
    if p.status == "ready":
        raise AppError("already_done", "This video is already processed. Use “Find more moments” to analyse it again.", 409)
    service.enqueue_process(db, p)
    return project_view(db, p)


class Analyse(BaseModel):
    target_duration: int = Field(60, ge=10, le=180)
    clip_count: int = Field(5, ge=1, le=50)
    provider: Literal["auto", "openai", "anthropic", "both", "builtin"] | None = None
    focus: str = Field("", max_length=300)
    auto_create: bool = True


@router.post("/projects/{pid}/analyse", status_code=202)
def analyse(pid: str, body: Analyse, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    if p.status not in ("ready", "failed", "cancelled"):
        raise AppError("busy", "This video is still being processed.", 409)
    providers.choose(db, user, body.provider)
    p.options = {**p.options, **body.model_dump()}
    db.commit()
    service.enqueue_process(db, p, redo_analysis=True)
    return project_view(db, p)


# --- transcript --------------------------------------------------------------------------------------------


@router.get("/projects/{pid}/transcript")
def get_transcript(pid: str, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    t = db.get(Transcript, pid)
    if not t:
        return {"status": p.transcript_status, "language": None, "engine": None, "segments": [], "words": []}
    return {"status": p.transcript_status, "language": t.language, "engine": t.engine, "segments": t.segments, "words": t.words}


@router.get("/projects/{pid}/transcript.srt")
def transcript_srt(pid: str, db: DB, user: CurrentUser):
    from fastapi.responses import Response

    p = service.get_project(db, user, pid)
    t = db.get(Transcript, pid)
    if not t or not t.words:
        raise AppError("no_transcript", "This video has no transcript yet.", 404)
    return Response(subtitles.to_srt(t.words, 0, p.duration), media_type="application/x-subrip", headers={"Content-Disposition": 'attachment; filename="transcript.srt"'})


@router.post("/projects/{pid}/subtitles")
def upload_subtitles(pid: str, file: UploadFile, db: DB, user: CurrentUser):
    """Replace the automatic transcript with the creator's own SRT/VTT file."""
    p = service.get_project(db, user, pid)
    if p.duration is None:
        raise AppError("awaiting_source", "Attach the video before adding subtitles.", 409)
    if db.scalar(select(Job).where(Job.dedupe_key == f"process:{pid}", Job.status.in_(queue.LIVE))):
        raise AppError("busy", "Wait until processing finishes, then replace the subtitles.", 409)
    raw = file.file.read(5 * 1024 * 1024 + 1)
    if len(raw) > 5 * 1024 * 1024:
        raise AppError("too_large", "Subtitle files can be at most 5 MB.", 413)
    words = subtitles.parse(raw, p.duration)
    t = db.get(Transcript, pid) or Transcript(project_id=pid)
    t.words, t.segments, t.engine, t.language, t.partial = words, transcribe.to_segments(words), "uploaded subtitles", t.language, None
    db.add(t)
    p.transcript_status, p.notice = "ready", None
    p.steps_done = [*{*p.steps_done, "transcribe"}]
    db.commit()
    return {"words": len(words), "segments": len(t.segments)}


# --- media ---------------------------------------------------------------------------------------------------


@router.get("/projects/{pid}/video")
def project_video(pid: str, db: DB, user: CurrentUser):
    return serve(service.get_project(db, user, pid).proxy_key, "video/mp4")


@router.get("/projects/{pid}/thumbnail")
def project_thumb(pid: str, db: DB, user: CurrentUser):
    return serve(service.get_project(db, user, pid).thumb_key, "image/jpeg")


# --- assistant -----------------------------------------------------------------------------------------------


def _chat_view(m: ChatMessage) -> dict:
    return {"id": m.id, "role": m.role, "content": m.content, **m.data, "created_at": views.iso(m.created_at)}


@router.get("/projects/{pid}/chat")
def chat_history(pid: str, db: DB, user: CurrentUser):
    service.get_project(db, user, pid)
    rows = db.scalars(select(ChatMessage).where(ChatMessage.project_id == pid).order_by(ChatMessage.created_at.desc()).limit(100)).all()
    return {"available": [p.name for n in providers.AI_PROVIDERS if (p := providers.resolve(db, user, n))], "messages": [_chat_view(m) for m in reversed(rows)]}


class Ask(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    provider: Literal["openai", "anthropic"] | None = None


@router.post("/projects/{pid}/chat")
def chat(pid: str, body: Ask, db: DB, user: CurrentUser):
    limiter.check(f"chat:{user.id}", 30, 300, "messages")
    p = service.get_project(db, user, pid)
    pref = body.provider or (None if user.ai_preference in ("both", "builtin") else user.ai_preference)
    chosen = providers.choose(db, user, pref or "auto")
    if not chosen:
        raise AppError("provider_not_configured", "The assistant needs an OpenAI or Claude API key. Add one in Settings.", 409)
    t = db.get(Transcript, pid)
    clips = db.scalars(select(Clip).where(Clip.project_id == pid).order_by(Clip.start)).all()
    prev = db.scalars(select(ChatMessage).where(ChatMessage.project_id == pid).order_by(ChatMessage.created_at.desc()).limit(12)).all()
    history = [{"role": m.role, "content": m.content} for m in reversed(prev)]
    db.rollback()  # don't hold a transaction open while the model thinks
    try:
        res = assistant.ask(chosen[0], p, t.segments if t else [], clips, history, body.message)
    finally:
        providers.record_usage(db, user.id, chosen[0])
        db.commit()
    q = ChatMessage(user_id=user.id, project_id=pid, role="user", content=body.message, created_at=utcnow())
    a = ChatMessage(user_id=user.id, project_id=pid, role="assistant", content=res.pop("reply"), data=res, created_at=utcnow())
    db.add_all([q, a])
    db.commit()
    return [_chat_view(q), _chat_view(a)]


@router.delete("/projects/{pid}/chat", status_code=204)
def clear_chat(pid: str, db: DB, user: CurrentUser):
    service.get_project(db, user, pid)
    db.query(ChatMessage).where(ChatMessage.project_id == pid).delete()
    db.commit()
