from typing import Literal

from fastapi import APIRouter, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from .. import queue, service
from ..ai import social
from ..errors import AppError
from ..media.style import FONTS, ClipStyle, Word, em_scale, font_path
from ..models import Clip, Job, Moment, MusicTrack, Transcript
from ..security import verify_signature
from ..speech import subtitles
from ..storage import get_storage
from . import views
from .deps import DB, CurrentUser, limiter
from .files import safe_filename, serve

router = APIRouter(prefix="/api", tags=["clips"])


def live_job(db, cid: str, type_: str) -> Job | None:
    return db.scalar(select(Job).where(Job.clip_id == cid, Job.type == type_, Job.status.in_(queue.LIVE)))


def full(db, c: Clip) -> dict:
    prev = db.scalar(select(Job).where(Job.clip_id == c.id, Job.type == "preview").order_by(Job.created_at.desc()).limit(1))
    p = c.project
    return {**views.clip(c, live_job(db, c.id, "render"), full=True), "preview_job": views.job(prev) if prev else None, "project": {"id": p.id, "title": p.title, "duration": p.duration, "proxy": f"/api/projects/{p.id}/video" if p.proxy_key else None, "width": p.media.get("width"), "height": p.media.get("height"), "has_audio": p.media.get("has_audio"), "can_render": bool(p.source_key)}}


class NewClip(BaseModel):
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    title: str = Field("", max_length=200)
    reason: str | None = Field(None, max_length=1000)
    moment_id: str | None = None
    origin: Literal["manual", "assistant"] = "manual"
    render: bool = True


@router.post("/projects/{pid}/clips", status_code=201)
def create(pid: str, body: NewClip, db: DB, user: CurrentUser):
    p = service.get_project(db, user, pid)
    moment = db.get(Moment, body.moment_id) if body.moment_id else None
    if body.moment_id and (not moment or moment.project_id != pid):
        raise AppError("not_found", "That suggestion no longer exists.", 404)
    c = service.create_clip(db, p, start=body.start, end=body.end, title=body.title.strip(), origin="ai" if moment else body.origin, moment=moment, reason=body.reason)
    if body.render:
        service.enqueue_render(db, c)
    return full(db, c)


@router.get("/clips")
def list_clips(db: DB, user: CurrentUser, status: str = "", limit: int = Query(60, ge=1, le=200), offset: int = Query(0, ge=0)):
    q = select(Clip).where(Clip.user_id == user.id)
    if status == "ready":
        q = q.where(Clip.output_key.is_not(None))
    elif status:
        q = q.where(Clip.status == status)
    rows = db.scalars(q.order_by(Clip.created_at.desc()).limit(limit).offset(offset)).all()
    live = {j.clip_id: j for j in db.scalars(select(Job).where(Job.user_id == user.id, Job.type == "render", Job.status.in_(queue.LIVE)))}
    return [{**views.clip(c, live.get(c.id)), "project_title": c.project.title} for c in rows]


@router.get("/clips/{cid}")
def get(cid: str, db: DB, user: CurrentUser):
    return full(db, service.get_clip(db, user, cid))


class SocialPatch(BaseModel):
    title: str | None = Field(None, max_length=100)
    description: str | None = Field(None, max_length=1000)
    hook: str | None = Field(None, max_length=80)
    hashtags: list[str] | None = Field(None, max_length=30)
    youtube: str | None = Field(None, max_length=5000)
    instagram: str | None = Field(None, max_length=2200)
    facebook: str | None = Field(None, max_length=5000)
    tiktok: str | None = Field(None, max_length=2200)


class ClipPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=200)
    start: float | None = Field(None, ge=0, allow_inf_nan=False)
    end: float | None = Field(None, gt=0, allow_inf_nan=False)
    words: list[Word] | None = Field(None, max_length=3000)
    style: ClipStyle | None = None
    social: SocialPatch | None = None
    # The version being edited; a different one on the server means another tab changed it.
    expected_version: str | None = Field(None, max_length=32)

    @model_validator(mode="after")
    def _words(self):
        for w in self.words or []:
            if w.e <= w.s:
                raise ValueError(f"The caption word “{w.w}” ends before it starts.")
        return self


@router.patch("/clips/{cid}")
def update(cid: str, body: ClipPatch, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    if body.expected_version and body.expected_version != views.clip_version(c):
        raise AppError("edit_conflict", "This clip was changed somewhere else since you opened it.", 409)
    if body.title is not None:
        c.title = body.title.strip() or c.title
    words = [w.model_dump() for w in body.words if w.w.strip()] if body.words is not None else c.words
    if body.start is not None or body.end is not None:
        start, end = service.check_range(c.project, body.start if body.start is not None else c.start, body.end if body.end is not None else c.end)
        if (start, end) != (c.start, c.end):
            # Newly included speech is added from the transcript; edited words are kept.
            tr = db.get(Transcript, c.project_id)
            src = tr.words if tr else []
            add = [w for w in service.words_between(src, start, end) if w["e"] <= c.start + 0.02 or w["s"] >= c.end - 0.02]
            known = {(round(w["s"], 2), round(w["e"], 2)) for w in words}
            words = sorted([*words, *({**w, "k": False} for w in add if (round(w["s"], 2), round(w["e"], 2)) not in known)], key=lambda w: w["s"])
            c.start, c.end = start, end
    c.words = [w for w in words if w["e"] > c.start and w["s"] < c.end]
    if body.style is not None:
        mid = body.style.audio.music_id
        if mid and not ((m := db.get(MusicTrack, mid)) and m.user_id == user.id):
            raise AppError("music_missing", "That music track no longer exists.", 404)
        c.style = body.style.model_dump()
    if body.social is not None:
        merged = {**c.social, **body.social.model_dump(exclude_none=True)}
        c.social = {**merged, "hashtags": social.clean({"hashtags": merged.get("hashtags", [])})["hashtags"]}
    db.commit()
    return full(db, c)


@router.post("/clips/{cid}/captions/reset")
def reset_captions(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    tr = db.get(Transcript, c.project_id)
    if not tr or not tr.words:
        raise AppError("no_transcript", "This video has no transcript to restore captions from.", 409)
    c.words = service.mark_keywords(service.words_between(tr.words, c.start, c.end))
    db.commit()
    return full(db, c)


@router.delete("/clips/{cid}", status_code=204)
def delete(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    for j in db.scalars(select(Job).where(Job.clip_id == cid, Job.status.in_(queue.LIVE))):
        queue.request_cancel(db, j)
    keys = [c.output_key, c.preview_key, c.thumb_key]
    if c.preview_key:
        keys.append(c.preview_key.removesuffix(".mp4") + ".jpg")
    db.delete(c)
    db.commit()
    for k in keys:
        get_storage().delete(k)


@router.post("/clips/{cid}/render", status_code=202)
def render(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    if c.output_key and not service.is_stale(c):
        raise AppError("up_to_date", "This clip is already exported with these settings.", 409)
    service.require_quota(db, user, 20_000_000)
    service.enqueue_render(db, c)
    return full(db, c)


@router.post("/clips/{cid}/preview", status_code=202)
def preview(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    limiter.check(f"preview:{user.id}", 40, 600, "previews")
    if not views.clip(c, full=True)["preview"]:
        service.enqueue_render(db, c, preview=True)
    return full(db, c)


class WriteCopy(BaseModel):
    instructions: str = Field("", max_length=500)
    provider: Literal["auto", "openai", "anthropic", "builtin"] | None = None


@router.post("/clips/{cid}/social")
def write_copy(cid: str, body: WriteCopy, db: DB, user: CurrentUser):
    limiter.check(f"social:{user.id}", 40, 600, "requests")
    c = service.get_clip(db, user, cid)
    service.write_social(db, user, c, body.instructions, body.provider)
    return full(db, c)


# --- files ---------------------------------------------------------------------------------------------------


@router.get("/clips/{cid}/video")
def video(cid: str, db: DB, user: CurrentUser):
    return serve(service.get_clip(db, user, cid).output_key, "video/mp4")


@router.get("/clips/{cid}/preview")
def preview_video(cid: str, db: DB, user: CurrentUser):
    return serve(service.get_clip(db, user, cid).preview_key, "video/mp4")


@router.get("/clips/{cid}/thumbnail")
def thumbnail(cid: str, db: DB, user: CurrentUser):
    return serve(service.get_clip(db, user, cid).thumb_key, "image/jpeg")


@router.get("/clips/{cid}/download")
def download(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    return serve(c.output_key, "video/mp4", safe_filename(c.title, ".mp4"))


@router.get("/clips/{cid}/captions.srt")
def captions(cid: str, db: DB, user: CurrentUser):
    c = service.get_clip(db, user, cid)
    return Response(subtitles.to_srt(c.words, c.start, c.end), media_type="application/x-subrip", headers={"Content-Disposition": f'attachment; filename="{safe_filename(c.title, ".srt")}"'})


@router.get("/shared/clips/{cid}")
def signed_download(cid: str, exp: int, sig: str, db: DB):
    """Time-limited links handed out through MCP, where the browser session isn't available."""
    if not verify_signature(f"clip:{cid}", exp, sig):
        raise AppError("link_expired", "This download link has expired. Ask for a new one, or open the clip in ViralClip.", 410)
    c = db.get(Clip, cid)
    if not c:
        raise AppError("not_found", "Clip not found.", 404)
    return serve(c.output_key, "video/mp4", safe_filename(c.title, ".mp4"))


# --- fonts, so the editor preview uses the very files the renderer uses --------------------------------------


@router.get("/fonts")
def fonts():
    return [{"id": k, "label": v[3], "url": f"/api/fonts/{k}.ttf", "scale": round(em_scale(k), 4)} for k, v in FONTS.items()]


@router.get("/fonts/{name}.ttf")
def font(name: str):
    from fastapi.responses import FileResponse

    if name not in FONTS:
        raise AppError("not_found", "Font not found.", 404)
    return FileResponse(font_path(name), media_type="font/ttf", headers={"Cache-Control": "public, max-age=604800"})
