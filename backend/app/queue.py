"""A durable job queue in the application database.

No separate broker: PostgreSQL (or SQLite for a single machine) already gives us durability, and a
partial unique index rules out duplicate live jobs. Claims are an atomic conditional UPDATE, so any
number of workers can run side by side.
"""

from datetime import timedelta

from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import utcnow
from .models import Clip, Job, Project, SocialPost

LEASE = timedelta(seconds=90)
LIVE = ("queued", "running")


def enqueue(db: Session, type_: str, *, user_id: str, dedupe_key: str, project_id=None, clip_id=None, payload=None, priority=0, max_attempts=3) -> tuple[Job, bool]:
    """Add a job, or return the one already in flight for the same key. Commits."""
    job = Job(type=type_, user_id=user_id, project_id=project_id, clip_id=clip_id, dedupe_key=dedupe_key, payload=payload or {}, priority=priority, max_attempts=max_attempts)
    db.add(job)
    try:
        db.commit()
        return job, True
    except IntegrityError:
        db.rollback()
        existing = db.scalar(select(Job).where(Job.dedupe_key == dedupe_key, Job.status.in_(LIVE)))
        if existing is None:  # it finished between our insert and this read
            return enqueue(db, type_, user_id=user_id, dedupe_key=dedupe_key, project_id=project_id, clip_id=clip_id, payload=payload, priority=priority, max_attempts=max_attempts)
        return existing, False


def claim(db: Session, worker_id: str) -> Job | None:
    for _ in range(5):
        now = utcnow()
        cand = db.scalar(select(Job.id).where(Job.status == "queued", Job.run_after <= now).order_by(Job.priority.desc(), Job.created_at).limit(1))
        if cand is None:
            db.rollback()
            return None
        res = db.execute(
            update(Job)
            .where(Job.id == cand, Job.status == "queued")
            .values(status="running", locked_by=worker_id, heartbeat_at=now, started_at=now, attempts=Job.attempts + 1, error_code=None, error_message=None, stage="Starting")
        )
        db.commit()
        if res.rowcount == 1:
            return db.get(Job, cand, populate_existing=True)
    return None


def finish(db: Session, job_id: str, worker_id: str, **values) -> bool:
    """Close a job, but only while we still hold its lease."""
    values.setdefault("finished_at", utcnow())
    res = db.execute(update(Job).where(Job.id == job_id, Job.locked_by == worker_id, Job.status == "running").values(**values))
    db.commit()
    return res.rowcount == 1


def reap_stale(db: Session) -> list[str]:
    """Requeue jobs whose worker died; give up on ones that keep killing workers."""
    now = utcnow()
    stale = db.scalars(select(Job).where(Job.status == "running", or_(Job.heartbeat_at.is_(None), Job.heartbeat_at < now - LEASE))).all()
    out = []
    for j in stale:
        # publish must never be replayed blindly: the post may already exist in Buffer.
        dead = j.attempts >= j.max_attempts or j.type == "publish" or j.cancel_requested
        res = db.execute(
            update(Job)
            .where(Job.id == j.id, Job.status == "running", Job.heartbeat_at == j.heartbeat_at)
            .values(
                status="cancelled" if j.cancel_requested else "failed" if dead else "queued",
                locked_by=None,
                stage="Stopped" if dead else "Waiting to resume",
                error_code="worker_lost" if dead else None,
                error_message="The processing worker stopped responding (it may have run out of memory)." if dead else None,
                finished_at=now if dead else None,
            )
        )
        if res.rowcount == 1:
            out.append(j.id)
            if dead:
                mark_target_failed(db, j, "worker_lost", "The processing worker stopped responding. Try again; if it keeps happening, the server may need more memory.", cancelled=j.cancel_requested)
    db.commit()
    return out


def mark_target_failed(db: Session, job: Job, code: str, message: str, cancelled: bool = False) -> None:
    """Reflect a terminal job state on the thing the job was for."""
    if job.type == "process" and job.project_id:
        db.execute(update(Project).where(Project.id == job.project_id).values(status="cancelled" if cancelled else "failed", error_code=code, error_message=message))
    elif job.type == "render" and job.clip_id:
        clip = db.get(Clip, job.clip_id)
        if clip:
            clip.status = "ready" if clip.output_key and cancelled else "draft" if cancelled else "failed"
            clip.error_code, clip.error_message = (None, None) if cancelled else (code, message)
    elif job.type == "publish":
        post = db.get(SocialPost, job.payload.get("post_id"))
        if post and post.status not in ("confirmed", "failed", "unknown"):
            submitted = post.status == "submitting"
            post.status = "unknown" if submitted else "failed"
            post.error_message = "The connection dropped while Buffer was creating the post, so we can't tell whether it was created. Check your Buffer queue before sending again." if submitted else message


def request_cancel(db: Session, job: Job) -> Job:
    if job.status == "queued":
        res = db.execute(update(Job).where(Job.id == job.id, Job.status == "queued").values(status="cancelled", stage="Cancelled", finished_at=utcnow()))
        if res.rowcount:
            mark_target_failed(db, job, "cancelled", "Cancelled before it started.", cancelled=True)
    db.execute(update(Job).where(Job.id == job.id, Job.status == "running").values(cancel_requested=True, stage="Cancelling"))
    db.commit()
    db.refresh(job)
    return job
