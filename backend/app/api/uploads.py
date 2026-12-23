"""Resumable uploads: the browser sends a file in parts and can carry on after a dropped connection."""

import re
from pathlib import Path

import anyio
from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select, update

from .. import service, settings_store
from ..config import get_settings
from ..db import SessionLocal, utcnow
from ..errors import AppError, NotFound
from ..models import Upload, User
from ..storage import require_disk
from .deps import DB, CurrentUser, limiter

router = APIRouter(prefix="/api/uploads", tags=["uploads"])
EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mpg", ".mpeg", ".ts", ".mts", ".m2ts", ".3gp", ".flv", ".wmv"}
PART = 8 * 1024 * 1024
MAX_PART = 32 * 1024 * 1024


def upload_path(uid: str) -> Path:
    d = get_settings().data_dir / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d / uid


def view(u: Upload) -> dict:
    return {"id": u.id, "filename": u.filename, "size": u.size, "received": u.received, "status": u.status, "part_size": PART}


class NewUpload(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0)
    fingerprint: str = Field("", max_length=80, pattern=r"^[\w\-.]*$")


@router.post("", status_code=201)
def create(body: NewUpload, db: DB, user: CurrentUser):
    limiter.check(f"upload:{user.id}", 60, 3600, "uploads")
    name = re.sub(r"[\x00-\x1f/\\]", "_", body.filename)
    if Path(name).suffix.lower() not in EXTENSIONS:
        raise AppError("unsupported_format", f"“{name}” isn't a supported video type. Use MP4, MOV, MKV, WebM, AVI or MPEG.", 415)
    limit = settings_store.load(db).max_upload_mb
    if body.size > limit * 1024 * 1024:
        raise AppError("too_large", f"This file is {body.size / 1048576:.0f} MB. The limit is {limit} MB.", 413)
    if body.fingerprint:
        old = db.scalar(select(Upload).where(Upload.user_id == user.id, Upload.fingerprint == body.fingerprint, Upload.size == body.size, Upload.status != "consumed").order_by(Upload.created_at.desc()))
        if old and upload_path(old.id).exists():
            return view(old)
    service.require_quota(db, user, body.size)
    require_disk(body.size)
    u = Upload(user_id=user.id, filename=name, size=body.size, fingerprint=body.fingerprint)
    db.add(u)
    db.commit()
    upload_path(u.id).touch()
    return view(u)


def own(db, user: User, uid: str) -> Upload:
    u = db.get(Upload, uid)
    if not u or u.user_id != user.id:
        raise NotFound("Upload")
    return u


@router.get("/{uid}")
def status(uid: str, db: DB, user: CurrentUser):
    return view(own(db, user, uid))


@router.put("/{uid}")
async def put_part(uid: str, request: Request, user: CurrentUser, offset: int = Query(ge=0)):
    def load():
        with SessionLocal() as db:
            return own(db, user, uid)

    u = await anyio.to_thread.run_sync(load)
    if u.status != "receiving":
        return view(u)
    if offset != u.received:
        raise AppError("offset_mismatch", "The upload is at a different position. Resuming from there.", 409, data={"received": u.received})
    limit = min(MAX_PART, u.size - offset)
    got = 0
    path = upload_path(uid)
    try:
        async with await anyio.open_file(path, "r+b") as f:
            await f.seek(offset)
            async for chunk in request.stream():
                if got + len(chunk) > limit:
                    raise AppError("part_too_large", "This part is larger than expected.", 413)
                await f.write(chunk)
                got += len(chunk)
    except FileNotFoundError:
        raise AppError("upload_expired", "This upload expired. Start again.", 410) from None
    except OSError as e:
        if e.errno == 28:
            raise AppError("insufficient_storage", "The server ran out of disk space.", 507) from e
        raise

    def commit():
        with SessionLocal() as db:
            total = offset + got
            # Conditional on the old offset, so two tabs sending the same part can't both advance it.
            ok = db.execute(update(Upload).where(Upload.id == uid, Upload.received == offset, Upload.status == "receiving").values(received=total, updated_at=utcnow(), status="complete" if total == u.size else "receiving")).rowcount
            db.commit()
            row = db.get(Upload, uid)
            if not ok:
                raise AppError("offset_mismatch", "The upload is at a different position. Resuming from there.", 409, data={"received": row.received if row else 0})
            return view(row)

    return await anyio.to_thread.run_sync(commit)


@router.delete("/{uid}", status_code=204)
def cancel(uid: str, db: DB, user: CurrentUser):
    u = own(db, user, uid)
    upload_path(uid).unlink(missing_ok=True)
    db.delete(u)
    db.commit()
