"""Structured logging and the persistent event log shown in the admin panel."""

import json
import logging
import traceback

from .config import get_settings
from .db import SessionLocal
from .models import EventLog

log = logging.getLogger("viralclip")


class JsonFormatter(logging.Formatter):
    def format(self, record):
        out = {"ts": self.formatTime(record), "level": record.levelname, "logger": record.name, "msg": record.getMessage()}
        for k in ("request_id", "job_id", "method", "path", "status", "ms"):
            if hasattr(record, k):
                out[k] = getattr(record, k)
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        return json.dumps(out, default=str)


def configure_logging() -> None:
    s = get_settings()
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter() if s.environment == "production" else logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(s.log_level.upper())
    # httpx logs full URLs at INFO, which can include query-string credentials.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)


def log_event(level: str, source: str, code: str, message: str, *, exc: BaseException | None = None, detail: str | None = None, user_id=None, job_id=None, request_id=None) -> None:
    """Never raises: logging must not turn a handled failure into a crash."""
    if exc is not None and detail is None:
        detail = "".join(traceback.format_exception(exc))[-8000:]
    try:
        with SessionLocal() as db:
            db.add(EventLog(level=level, source=source, code=code, message=message[:2000], detail=detail, user_id=user_id, job_id=job_id, request_id=request_id))
            db.commit()
    except Exception:
        log.exception("could not write event log")
