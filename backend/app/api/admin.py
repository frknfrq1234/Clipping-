import shutil
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import delete, func, select, text

from .. import __version__, queue, service, settings_store
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError, NotFound
from ..events import log_event
from ..integrations import buffer as buf
from ..integrations import youtube
from ..media.ffmpeg import ffmpeg_version
from ..models import AuthSession, Clip, Credential, EventLog, Job, Project, SocialPost, UsageEvent, User, WorkerNode
from ..storage import disk_free, get_storage
from . import views
from .auth import make_reset_link
from .deps import DB, Admin
from .integrations import AiName, KeyIn, provider_view, save_key, test_key
from .misc import job_titles, retry_job, workers_online

router = APIRouter(prefix="/api/admin", tags=["admin"])


def audit(user: User, code: str, message: str) -> None:
    log_event("audit", "admin", code, f"{user.email}: {message}", user_id=user.id)


@router.get("/overview")
def overview(db: DB, _: Admin):
    n = lambda q: db.scalar(q) or 0  # noqa: E731
    count = lambda m, *w: n(select(func.count()).select_from(m).where(*w))  # noqa: E731
    now = utcnow()
    since = now - timedelta(days=14)
    days: dict[str, dict] = {(now - timedelta(days=i)).date().isoformat(): {"projects": 0, "clips": 0, "ai_calls": 0} for i in range(13, -1, -1)}
    for key, col, extra in (("projects", Project.created_at, []), ("clips", UsageEvent.created_at, [UsageEvent.kind == "render"]), ("ai_calls", UsageEvent.created_at, [UsageEvent.kind == "ai"])):
        for d in db.scalars(select(col).where(col > since, *extra)):
            if (k := d.date().isoformat()) in days:
                days[k][key] += 1
    ai = db.execute(select(UsageEvent.provider, UsageEvent.model, func.count(), func.sum(UsageEvent.input_tokens), func.sum(UsageEvent.output_tokens)).where(UsageEvent.kind == "ai", UsageEvent.created_at > now - timedelta(days=30)).group_by(UsageEvent.provider, UsageEvent.model)).all()
    return {
        "users": count(User), "active_users": n(select(func.count(func.distinct(AuthSession.user_id))).where(AuthSession.last_seen_at > now - timedelta(days=7))), "projects": count(Project), "clips": count(Clip, Clip.output_key.is_not(None)),
        "posts_confirmed": count(SocialPost, SocialPost.status == "confirmed"), "jobs": {s: count(Job, Job.status == s) for s in ("queued", "running", "failed")},
        "stored_bytes": n(select(func.sum(Project.size_bytes))) + n(select(func.sum(Clip.size_bytes))), "errors_24h": count(EventLog, EventLog.level == "error", EventLog.created_at > now - timedelta(days=1)),
        "daily": [{"date": d, **v} for d, v in days.items()], "ai_usage": [{"provider": p, "model": m, "calls": c, "input_tokens": i, "output_tokens": o} for p, m, c, i, o in ai],
    }  # fmt: skip


@router.get("/health")
def health(db: DB, _: Admin):
    checks = []

    def check(name, fn):
        try:
            ok, detail = fn()
        except Exception as e:
            ok, detail = False, f"{type(e).__name__}: {str(e)[:200]}"
        checks.append({"name": name, "ok": ok, "detail": detail})

    s = get_settings()

    def database():
        db.execute(text("select 1"))
        return True, db.get_bind().dialect.name + (" (single machine only)" if s.is_sqlite else "")

    def storage():
        get_storage().check()
        return True, f"{get_storage().name}, writable"

    def disk():
        free, total = disk_free(), shutil.disk_usage(s.data_dir).total
        return free > 2 * 1024**3, f"{free / 1e9:.1f} GB free of {total / 1e9:.0f} GB"

    def worker():
        n = workers_online(db)
        return n > 0, f"{n} online" if n else "No worker is running, so videos will wait in the queue. Start one with: python -m app.worker"

    def ff():
        v = ffmpeg_version()
        return bool(v), v or "FFmpeg was not found on the API server"

    def speech():
        nodes = db.scalars(select(WorkerNode).where(WorkerNode.last_seen_at > utcnow() - timedelta(seconds=45))).all()
        if settings_store.load(db).transcription_engine == "openai":
            return True, "OpenAI transcription"
        names = {w.info.get("speech") for w in nodes}
        if not nodes:
            return False, "Unknown until a worker is running"
        return None not in names, ", ".join(sorted(x for x in names if x)) or "The worker has no speech engine installed (pip install -r requirements-worker.txt)"

    def backlog():
        old = db.scalar(select(func.min(Job.created_at)).where(Job.status == "queued", Job.run_after <= utcnow()))
        wait = (utcnow() - old).total_seconds() if old else 0
        return wait < 900, f"Oldest waiting job: {int(wait // 60)} min" if old else "Nothing waiting"

    for name, fn in (("Database", database), ("File storage", storage), ("Disk space", disk), ("Workers", worker), ("FFmpeg", ff), ("Speech recognition", speech), ("Job queue", backlog)):
        check(name, fn)
    checks.append({"name": "Email", "ok": bool(s.smtp_host), "optional": True, "detail": "SMTP configured" if s.smtp_host else "Not set up. Password resets need a link from an administrator."})
    checks.append({"name": "Public HTTPS address", "ok": s.app_url.startswith("https://"), "optional": True, "detail": s.app_url if s.app_url.startswith("https://") else f"{s.app_url} — ChatGPT can only reach the MCP server over public HTTPS"})
    workers = [{"id": w.id, "last_seen_at": views.iso(w.last_seen_at), "started_at": views.iso(w.started_at), "active_jobs": w.active_jobs, "concurrency": w.concurrency, "online": w.last_seen_at > utcnow() - timedelta(seconds=45), **w.info} for w in db.scalars(select(WorkerNode))]
    return {"version": __version__, "environment": s.environment, "ok": all(c["ok"] for c in checks if not c.get("optional")), "checks": checks, "workers": workers}


# --- users ----------------------------------------------------------------------------------------------------------


@router.get("/users")
def users(db: DB, _: Admin, q: str = "", limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    base = select(User)
    if q:
        base = base.where(User.email.contains(q.lower(), autoescape=True) | User.name.icontains(q, autoescape=True))
    total = db.scalar(select(func.count()).select_from(base.subquery()))
    rows = db.scalars(base.order_by(User.created_at.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [{**views.user(u), "is_active": u.is_active, "last_login_at": views.iso(u.last_login_at), "quota_bytes": u.quota_bytes, "used_bytes": service.used_bytes(db, u.id), "effective_quota": service.quota_bytes(db, u), "projects": db.scalar(select(func.count()).select_from(Project).where(Project.user_id == u.id))} for u in rows]}


class UserPatch(BaseModel):
    role: Literal["user", "admin"] | None = None
    is_active: bool | None = None
    quota_gb: float | None = Field(None, ge=0, le=100000)
    use_default_quota: bool = False


def _target(db, uid: str) -> User:
    u = db.get(User, uid)
    if not u:
        raise NotFound("User")
    return u


def _keep_an_admin(db, u: User) -> None:
    others = db.scalar(select(func.count()).select_from(User).where(User.role == "admin", User.is_active, User.id != u.id))
    if u.role == "admin" and not others:
        raise AppError("last_admin", "This is the only active administrator. Make someone else an administrator first.", 409)


@router.patch("/users/{uid}")
def patch_user(uid: str, body: UserPatch, db: DB, me: Admin):
    u = _target(db, uid)
    if (body.role == "user" and u.role == "admin") or body.is_active is False:
        _keep_an_admin(db, u)
    if body.role:
        u.role = body.role
    if body.is_active is not None:
        u.is_active = body.is_active
        if not body.is_active:
            db.execute(delete(AuthSession).where(AuthSession.user_id == uid))
    if body.use_default_quota:
        u.quota_bytes = None
    elif body.quota_gb is not None:
        u.quota_bytes = int(body.quota_gb * settings_store.GB)
    db.commit()
    audit(me, "user_changed", f"changed {u.email}: {body.model_dump(exclude_none=True, exclude_defaults=True)}")
    return {"ok": True}


@router.delete("/users/{uid}", status_code=204)
def delete_user(uid: str, db: DB, me: Admin):
    u = _target(db, uid)
    if u.id == me.id:
        raise AppError("own_account", "You can't delete the account you're signed in with.", 409)
    _keep_an_admin(db, u)
    for p in db.scalars(select(Project).where(Project.user_id == uid)).all():
        service.delete_project(db, p)
    get_storage().delete_prefix(f"music/{uid}")
    email = u.email
    db.delete(u)
    db.commit()
    audit(me, "user_deleted", f"deleted {email} and all their files")


@router.post("/users/{uid}/reset-link")
def reset_link(uid: str, db: DB, me: Admin):
    u = _target(db, uid)
    link = make_reset_link(db, u)
    audit(me, "reset_link", f"created a password reset link for {u.email}")
    return {"url": link, "expires_in_hours": 2}


# --- jobs and logs ------------------------------------------------------------------------------------------------------


@router.get("/jobs")
def jobs(db: DB, _: Admin, status: str = "", limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    q = select(Job)
    if status:
        q = q.where(Job.status.in_(queue.LIVE) if status == "active" else Job.status == status)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(Job.created_at.desc()).limit(limit).offset(offset)).all()
    emails = dict(db.execute(select(User.id, User.email).where(User.id.in_([j.user_id for j in rows]))).all())
    titles = job_titles(db, rows)
    return {"total": total, "items": [{**views.job(j, titles[j.id]), "user": emails.get(j.user_id), "worker": j.locked_by} for j in rows]}


@router.post("/jobs/{jid}/{action}")
def job_action(jid: str, action: Literal["retry", "cancel"], db: DB, me: Admin):
    j = db.get(Job, jid)
    if not j:
        raise NotFound("Job")
    if action == "retry":
        if j.type == "publish":  # nobody but the owner may send something to their social accounts
            raise AppError("owner_only", "Only the account owner can send this post again.", 403)
        out = retry_job(db, j)
    else:
        if j.status not in queue.LIVE:
            raise AppError("not_running", "This job has already finished.", 409)
        out = queue.request_cancel(db, j)
    audit(me, f"job_{action}", f"{action} job {jid}")
    return views.job(out)


@router.get("/logs")
def logs(db: DB, _: Admin, level: str = "", limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0)):
    q = select(EventLog)
    if level:
        q = q.where(EventLog.level == level)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(EventLog.created_at.desc()).limit(limit).offset(offset))
    return {"total": total, "items": [{"id": e.id, "level": e.level, "source": e.source, "code": e.code, "message": e.message, "detail": e.detail, "job_id": e.job_id, "request_id": e.request_id, "created_at": views.iso(e.created_at)} for e in rows]}


# --- settings and integrations ----------------------------------------------------------------------------------------------


@router.get("/settings")
def get_settings_(db: DB, _: Admin):
    return {"settings": settings_store.load(db, fresh=True).model_dump(), "secrets": {k: bool(settings_store.get_secret(db, k)) for k in sorted(settings_store.SECRET_KEYS)}, "youtube_importer_installed": youtube.importer_available(), "buffer_redirect_uri": buf.redirect_uri()}


@router.put("/settings")
def put_settings(body: dict[str, Any], db: DB, me: Admin):
    unknown = set(body) - set(settings_store.ServiceSettings.model_fields) - settings_store.SECRET_KEYS
    if unknown:
        raise AppError("unknown_setting", f"Unknown setting: {', '.join(sorted(unknown))}.", 422)
    if body.get("youtube_import_enabled") and not youtube.importer_available():
        raise AppError("importer_missing", "The importer isn't installed on this server. Install requirements-youtube.txt first.", 409)
    try:
        settings_store.save(db, {k: v for k, v in body.items() if k not in settings_store.SECRET_KEYS})
    except ValidationError as e:
        err = e.errors()[0]
        raise AppError("invalid_input", f"{str(err['loc'][0]).replace('_', ' ').capitalize()}: {err['msg']}", 422) from None
    for k in settings_store.SECRET_KEYS & set(body):
        settings_store.set_secret(db, k, str(body[k] or "").strip())
    audit(me, "settings", f"changed settings: {', '.join(sorted(body))}")
    return get_settings_(db, me)


@router.get("/integrations")
def integrations(db: DB, _: Admin):
    creds = db.execute(select(Credential.provider, Credential.status, func.count()).where(Credential.owner_key != "platform").group_by(Credential.provider, Credential.status)).all()
    return {"providers": [provider_view(db, None, n) for n in ("openai", "anthropic")], "user_connections": [{"provider": p, "status": s, "count": c} for p, s, c in creds], "buffer_oauth": buf.oauth_configured(db)}


@router.put("/providers/{name}")
def put_provider(name: AiName, body: KeyIn, db: DB, me: Admin):
    out = save_key(db, None, name, body)
    audit(me, "provider_key", f"updated the shared {name} connection")
    return out


@router.post("/providers/{name}/test")
def test_provider(name: AiName, db: DB, _: Admin):
    return test_key(db, None, name)


@router.delete("/providers/{name}", status_code=204)
def delete_provider(name: AiName, db: DB, me: Admin):
    db.execute(delete(Credential).where(Credential.owner_key == "platform", Credential.provider == name))
    db.commit()
    audit(me, "provider_key", f"removed the shared {name} key")
