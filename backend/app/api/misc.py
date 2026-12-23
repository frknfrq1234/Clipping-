"""Dashboard, jobs and the music library."""

import shutil
import tempfile
from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, Form, Query, UploadFile
from sqlalchemy import func, select

from .. import queue, service, settings_store
from ..ai import providers
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError, NotFound
from ..integrations import buffer as buf
from ..media.ffmpeg import probe, run_ffmpeg
from ..models import Clip, Job, MusicTrack, Project, SocialPost, UsageEvent, WorkerNode, new_id
from ..storage import get_storage
from . import views
from .deps import DB, CurrentUser, limiter
from .files import serve

router = APIRouter(prefix="/api", tags=["general"])


def workers_online(db) -> int:
    return db.scalar(select(func.count()).select_from(WorkerNode).where(WorkerNode.last_seen_at > utcnow() - timedelta(seconds=45)))


def job_titles(db, jobs: list[Job]) -> dict[str, str]:
    clips = dict(db.execute(select(Clip.id, Clip.title).where(Clip.id.in_([j.clip_id for j in jobs if j.clip_id]))).all())
    projects = dict(db.execute(select(Project.id, Project.title).where(Project.id.in_([j.project_id for j in jobs if j.project_id]))).all())
    return {j.id: clips.get(j.clip_id) or projects.get(j.project_id) or "" for j in jobs}


@router.get("/dashboard")
def dashboard(db: DB, user: CurrentUser):
    n = lambda q: db.scalar(q) or 0  # noqa: E731
    mine = lambda m: select(func.count()).select_from(m).where(m.user_id == user.id)  # noqa: E731
    recent = db.scalars(select(Project).where(Project.user_id == user.id).order_by(Project.updated_at.desc()).limit(6)).all()
    counts = dict(db.execute(select(Clip.project_id, func.count()).where(Clip.project_id.in_([p.id for p in recent])).group_by(Clip.project_id)).all())
    active = db.scalars(select(Job).where(Job.user_id == user.id, Job.status.in_(queue.LIVE)).order_by(Job.created_at).limit(30)).all()
    # A failure stops counting once a later job for the same thing succeeded or is under way.
    failed = [j for j in db.scalars(select(Job).where(Job.user_id == user.id, Job.status == "failed", Job.finished_at > utcnow() - timedelta(days=14)).order_by(Job.created_at.desc()).limit(30)) if not _superseded(db, j)]
    titles = job_titles(db, [*active, *failed])
    cfg = settings_store.load(db)
    ai = {}
    for name in providers.AI_PROVIDERS:
        try:
            p = providers.resolve(db, user, name)
            cred = providers.get_credential(db, user.id, name) or providers.get_credential(db, None, name)
            ai[name] = {"configured": bool(p), "scope": p.scope if p else None, "status": (cred.status if cred else "untested") if p else None}
        except AppError as e:
            ai[name] = {"configured": False, "scope": None, "status": "error", "error": e.message}
    b = buf.credential(db, user.id)
    live = {j.project_id: j for j in active if j.type == "process"}
    return {
        "stats": {
            "videos_processed": n(mine(Project).where(Project.status == "ready")), "projects": n(mine(Project)), "clips": n(mine(Clip).where(Clip.output_key.is_not(None))),
            "processing_seconds": n(select(func.sum(UsageEvent.seconds)).where(UsageEvent.user_id == user.id, UsageEvent.kind.in_(("process", "render")))),
            "posts_confirmed": n(mine(SocialPost).where(SocialPost.status == "confirmed")),
        },
        "storage": service.storage_summary(db, user), "projects": [views.project(p, cfg, counts.get(p.id, 0), live.get(p.id)) for p in recent],
        "active_jobs": [views.job(j, titles[j.id]) for j in active], "failed_jobs": [views.job(j, titles[j.id]) for j in failed[:10]],
        "ai": ai, "buffer": {"connected": bool(b and b.status != "error"), "error": b.last_error if b else None, "channels": (b.meta.get("channels") or []) if b else []}, "workers_online": workers_online(db),
    }  # fmt: skip


def _superseded(db, j: Job) -> bool:
    return bool(db.scalar(select(Job.id).where(Job.dedupe_key == j.dedupe_key, Job.created_at > j.created_at).limit(1)))


@router.get("/jobs")
def jobs(db: DB, user: CurrentUser, status: str = "", limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    q = select(Job).where(Job.user_id == user.id, Job.type != "preview")
    if status == "active":
        q = q.where(Job.status.in_(queue.LIVE))
    elif status:
        q = q.where(Job.status == status)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(Job.created_at.desc()).limit(limit).offset(offset)).all()
    titles = job_titles(db, rows)
    return {"total": total, "workers_online": workers_online(db), "items": [{**views.job(j, titles[j.id]), "can_retry": j.status in ("failed", "cancelled") and not _superseded(db, j)} for j in rows]}


def own_job(db, user, jid: str) -> Job:
    j = db.get(Job, jid)
    if not j or j.user_id != user.id:
        raise NotFound("Job")
    return j


@router.get("/jobs/{jid}")
def job(jid: str, db: DB, user: CurrentUser):
    j = own_job(db, user, jid)
    return views.job(j, job_titles(db, [j])[j.id])


@router.post("/jobs/{jid}/cancel")
def cancel(jid: str, db: DB, user: CurrentUser):
    j = own_job(db, user, jid)
    if j.status not in queue.LIVE:
        raise AppError("not_running", "This job has already finished.", 409)
    return views.job(queue.request_cancel(db, j))


def retry_job(db, j: Job) -> Job:
    if j.status not in ("failed", "cancelled"):
        raise AppError("not_failed", "Only failed or cancelled jobs can be retried.", 409)
    if j.type == "process":
        return service.enqueue_process(db, db.get(Project, j.project_id))[0]
    if j.type in ("render", "preview"):
        return service.enqueue_render(db, db.get(Clip, j.clip_id), preview=j.type == "preview")[0]
    from .integrations import resend

    return resend(db, db.get(SocialPost, j.payload["post_id"]))


@router.post("/jobs/{jid}/retry", status_code=202)
def retry(jid: str, db: DB, user: CurrentUser):
    return views.job(retry_job(db, own_job(db, user, jid)))


# --- music ----------------------------------------------------------------------------------------------------


@router.get("/music")
def list_music(db: DB, user: CurrentUser):
    return [views.music(m) for m in db.scalars(select(MusicTrack).where(MusicTrack.user_id == user.id).order_by(MusicTrack.created_at.desc()))]


@router.post("/music", status_code=201)
def add_music(file: UploadFile, db: DB, user: CurrentUser, name: str = Form("", max_length=200), license_note: str = Form(min_length=3, max_length=500)):
    """Bring your own licensed track; the licence note records where the permission comes from."""
    limiter.check(f"music:{user.id}", 30, 3600, "uploads")
    limit = 60 * 1024 * 1024
    if (file.size or 0) > limit:
        raise AppError("too_large", "Music files can be at most 60 MB.", 413)
    service.require_quota(db, user, file.size or 0)
    work = Path(tempfile.mkdtemp(prefix="music-", dir=get_settings().work_dir))
    try:
        raw = work / "in"
        with raw.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        try:
            info = probe(raw)
        except AppError:
            info = {"has_audio": False}
        if not info["has_audio"]:
            raise AppError("unsupported_format", "This file has no readable audio. Use MP3, M4A, WAV, OGG or FLAC.", 415)
        if (info["duration"] or 0) < 1 or info["duration"] > 1200:
            raise AppError("bad_duration", "Music must be between 1 second and 20 minutes long.", 422)
        out = work / "out.m4a"
        # Re-encoded, so what's stored and played back is always a clean AAC file.
        run_ffmpeg(["-i", str(raw), "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-map_metadata", "-1", str(out)], timeout=300)
        mid = new_id()
        size = get_storage().put_file(out, f"music/{user.id}/{mid}.m4a", "audio/mp4")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    m = MusicTrack(id=mid, user_id=user.id, name=(name.strip() or Path(file.filename or "Track").stem)[:200], license_note=license_note.strip(), key=f"music/{user.id}/{mid}.m4a", duration=info["duration"], size_bytes=size)
    db.add(m)
    db.commit()
    return views.music(m)


def own_music(db, user, mid) -> MusicTrack:
    m = db.get(MusicTrack, mid)
    if not m or m.user_id != user.id:
        raise NotFound("Track")
    return m


@router.get("/music/{mid}/audio")
def music_audio(mid: str, db: DB, user: CurrentUser):
    return serve(own_music(db, user, mid).key, "audio/mp4")


@router.delete("/music/{mid}", status_code=204)
def delete_music(mid: str, db: DB, user: CurrentUser):
    m = own_music(db, user, mid)
    used = [c.title for c in db.scalars(select(Clip).where(Clip.user_id == user.id)) if (c.style.get("audio") or {}).get("music_id") == mid]
    if used:
        raise AppError("in_use", f"This track is used by {len(used)} clip(s), such as “{used[0]}”. Remove it there first.", 409)
    get_storage().delete(m.key)
    db.delete(m)
    db.commit()
