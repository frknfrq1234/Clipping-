"""Operations shared by the REST API, the MCP server and the worker."""

import re

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import queue, settings_store
from .ai import heuristics, providers, social
from .errors import AppError, NotFound
from .media.render import spec_hash
from .media.style import ClipStyle
from .models import Clip, Job, Moment, MusicTrack, Project, Transcript, Upload, User
from .storage import disk_free, get_storage

MIN_CLIP, MAX_CLIP = 3.0, 180.0


# --- storage accounting -----------------------------------------------------------------------------


def used_bytes(db: Session, user_id: str) -> int:
    total = 0
    for model, col in ((Project, Project.size_bytes), (Clip, Clip.size_bytes), (MusicTrack, MusicTrack.size_bytes)):
        total += db.scalar(select(func.coalesce(func.sum(col), 0)).where(model.user_id == user_id)) or 0
    total += db.scalar(select(func.coalesce(func.sum(Upload.received), 0)).where(Upload.user_id == user_id, Upload.status != "consumed")) or 0
    return int(total)


def quota_bytes(db: Session, user: User) -> int:
    return user.quota_bytes if user.quota_bytes is not None else int(settings_store.load(db).default_quota_gb * settings_store.GB)


def storage_summary(db: Session, user: User) -> dict:
    used, quota = used_bytes(db, user.id), quota_bytes(db, user)
    left = max(0, quota - used)
    # On local storage the disk may be the tighter limit.
    return {"used": used, "quota": quota, "available": min(left, disk_free()) if get_storage().name == "local" else left}


def require_quota(db: Session, user: User, size: int) -> None:
    s = storage_summary(db, user)
    if size > s["available"]:
        raise AppError("quota_exceeded", f"This needs {size / 1e9:.2f} GB, but you have {s['available'] / 1e9:.2f} GB left. Delete old projects to free up space.", 507)


# --- lookups ------------------------------------------------------------------------------------------


def get_project(db: Session, user: User, pid: str) -> Project:
    p = db.get(Project, pid)
    if not p or p.user_id != user.id:
        raise NotFound("Project")
    return p


def get_clip(db: Session, user: User, cid: str) -> Clip:
    c = db.get(Clip, cid)
    if not c or c.user_id != user.id:
        raise NotFound("Clip")
    return c


# --- clips ---------------------------------------------------------------------------------------------


def words_between(words: list[dict], start: float, end: float) -> list[dict]:
    return [w for w in words if w["e"] > start + 0.02 and w["s"] < end - 0.02]


def mark_keywords(words: list[dict]) -> list[dict]:
    """Highlight the few words that carry the clip: numbers, and terms that recur."""
    text = " ".join(w["w"] for w in words)
    keys = set(heuristics.keywords(text, 5))
    out = []
    for w in words:
        t = heuristics.tokens(w["w"])
        out.append({**w, "k": bool(re.search(r"\d", w["w"]) or (t and t[0] in keys))})
    return out


def check_range(project: Project, start: float, end: float) -> tuple[float, float]:
    if project.duration is None:
        raise AppError("not_processed", "This video hasn't been processed yet.", 409)
    if start < 0 or end > project.duration + 0.5:
        raise AppError("invalid_range", f"The clip must stay inside the video (0 to {project.duration:.1f} seconds).", 422)
    end = min(end, project.duration)
    if end - start < MIN_CLIP:
        raise AppError("invalid_range", f"A clip must be at least {MIN_CLIP:.0f} seconds long.", 422)
    if end - start > MAX_CLIP + 0.01:
        raise AppError("invalid_range", f"A clip can be at most {MAX_CLIP:.0f} seconds long.", 422)
    return round(float(start), 2), round(float(end), 2)


def create_clip(db: Session, project: Project, *, start: float, end: float, title: str = "", origin: str = "manual", moment: Moment | None = None, style: dict | None = None, reason: str | None = None) -> Clip:
    start, end = check_range(project, start, end)
    for c in db.scalars(select(Clip).where(Clip.project_id == project.id)):
        if abs(c.start - start) < 0.3 and abs(c.end - end) < 0.3:
            raise AppError("duplicate_clip", f"You already have a clip of this exact section: “{c.title}”.", 409, data={"clip_id": c.id})
    tr = db.get(Transcript, project.id)
    words = mark_keywords(words_between(tr.words if tr else [], start, end))
    text = " ".join(w["w"] for w in words)
    st = ClipStyle.model_validate(style or project.options.get("style") or {})
    if not title:
        title = moment.title if moment else heuristics.title_from([{"text": s} for s in re.split(r"(?<=[.?!])\s+", text)]) if text else f"Clip at {int(start) // 60}:{int(start) % 60:02d}"
    if not st.hook.text:
        st.hook.text = (moment.hook if moment else heuristics._trim(title, 60)) or ""
    st.hook.enabled = bool(st.hook.text) and st.hook.enabled
    clip = Clip(
        project_id=project.id, user_id=project.user_id, moment_id=moment.id if moment else None, origin=origin, title=title[:200], start=start, end=end,
        score=moment.score if moment else None, category=moment.category if moment else None, reason=(moment.reason if moment else reason),
        words=words, style=st.model_dump(), social=social.builtin(text, title, st.hook.text),
    )  # fmt: skip
    db.add(clip)
    db.commit()
    return clip


def is_stale(clip: Clip) -> bool:
    return bool(clip.output_key) and clip.rendered_hash != spec_hash(clip.start, clip.end, clip.words, clip.style)


def enqueue_render(db: Session, clip: Clip, *, preview: bool = False) -> tuple[Job, bool]:
    if not clip.project.source_key:
        raise AppError("source_missing", "The original video is no longer stored, so this clip can't be rendered again. The finished MP4 is still available to download.", 409)
    if not preview:
        clip.status = "rendering"
        clip.error_code = clip.error_message = None
    # Previews jump the line: someone is waiting in front of the editor.
    return queue.enqueue(db, "preview" if preview else "render", user_id=clip.user_id, project_id=clip.project_id, clip_id=clip.id, dedupe_key=f"{'preview' if preview else 'render'}:{clip.id}", priority=10 if preview else 5)


def enqueue_process(db: Session, project: Project, *, redo_analysis: bool = False) -> tuple[Job, bool]:
    if not project.source_key and not (project.source_type == "youtube" and project.options.get("import")):
        raise AppError("awaiting_source", "Attach the video file first. There is nothing to process yet.", 409)
    if redo_analysis:
        project.steps_done = [s for s in project.steps_done if s != "analyse"]
    project.status = "queued"
    project.error_code = project.error_message = None
    return queue.enqueue(db, "process", user_id=project.user_id, project_id=project.id, dedupe_key=f"process:{project.id}")


def write_social(db: Session, user: User, clip: Clip, instructions: str = "", preference: str | None = None) -> dict:
    text = " ".join(w["w"] for w in words_between(clip.words, clip.start, clip.end))
    chosen = providers.choose(db, user, preference)
    if not chosen:
        out = social.builtin(text, clip.title, clip.style.get("hook", {}).get("text", ""))
    else:
        if not text:
            raise AppError("no_transcript", "This clip has no speech to write about. Write the text yourself, or add subtitles to the project.", 422)
        try:
            out = social.with_ai(chosen[0], text, clip.title, clip.reason or "", instructions)
        finally:
            providers.record_usage(db, user.id, chosen[0])
            db.commit()
    clip.social = out
    db.commit()
    return out


def delete_project(db: Session, project: Project) -> None:
    for j in db.scalars(select(Job).where(Job.project_id == project.id, Job.status.in_(queue.LIVE))):
        queue.request_cancel(db, j)
    prefix = f"projects/{project.id}"
    db.delete(project)
    db.commit()
    get_storage().delete_prefix(prefix)
