import threading
import time
from collections import defaultdict, deque
from datetime import timedelta
from typing import Annotated

from fastapi import Depends, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db, utcnow
from ..errors import AppError
from ..models import AuthSession, User
from ..security import hash_token, new_token

COOKIE = "vc_session"
DB = Annotated[Session, Depends(get_db)]


def start_session(db: Session, user: User, request: Request, response: Response) -> None:
    s = get_settings()
    token = new_token()
    db.add(AuthSession(user_id=user.id, token_hash=hash_token(token), user_agent=(request.headers.get("user-agent") or "")[:300], ip=client_ip(request), expires_at=utcnow() + timedelta(days=s.session_days)))
    user.last_login_at = utcnow()
    db.commit()
    set_cookie(response, token, s.session_days * 86400)


def set_cookie(response: Response, value: str, max_age: int) -> None:
    s = get_settings()
    parts = [f"{COOKIE}={value}", "Path=/", f"Max-Age={max_age}", "HttpOnly", f"SameSite={s.cookie_samesite.capitalize()}"]
    if s.cookie_secure:
        parts.append("Secure")
    if s.cookie_samesite == "none":  # needed when the app is shown inside another site's frame
        parts.append("Partitioned")
    response.headers.append("set-cookie", "; ".join(parts))


def client_ip(request: Request) -> str:
    return (request.client.host if request.client else "")[:64]


def check_origin(request: Request) -> None:
    """CSRF defence for cookie-authenticated writes. Browsers send these headers and pages can't forge them."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    site, origin = request.headers.get("sec-fetch-site"), request.headers.get("origin")
    if site in ("same-origin", "none") or (not site and not origin):
        return
    if origin and origin.rstrip("/") in get_settings().allowed_origins:
        return
    raise AppError("bad_origin", "This request came from another website and was blocked. If this is your own domain, set APP_URL to it.", 403)


def session_from(request: Request, db: Session) -> AuthSession | None:
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    row = db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_token(token)))
    if row is None or row.expires_at < utcnow():
        return None
    if row.last_seen_at < utcnow() - timedelta(minutes=10):
        row.last_seen_at = utcnow()
        db.commit()
    return row


def current_user(request: Request, db: DB) -> User:
    row = session_from(request, db)
    user = db.get(User, row.user_id) if row else None
    if user is None:
        raise AppError("not_signed_in", "Sign in to continue.", 401)
    if not user.is_active:
        raise AppError("account_disabled", "This account has been disabled. Contact the administrator.", 403)
    check_origin(request)
    request.state.session_id = row.id
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def admin_user(user: CurrentUser) -> User:
    if user.role != "admin":
        raise AppError("admin_only", "Only administrators can do this.", 403)
    return user


Admin = Annotated[User, Depends(admin_user)]


class RateLimiter:
    """Sliding window, per process. Put a shared limiter in the reverse proxy when running many replicas."""

    def __init__(self):
        self.hits: dict[str, deque] = defaultdict(deque)
        self.lock = threading.Lock()

    def check(self, key: str, limit: int, window: int, what: str = "attempts") -> None:
        now = time.monotonic()
        with self.lock:
            if len(self.hits) > 20000:
                self.hits.clear()
            q = self.hits[key]
            while q and q[0] < now - window:
                q.popleft()
            if len(q) >= limit:
                wait = int(q[0] + window - now) + 1
                raise AppError("rate_limited", f"Too many {what}. Try again in {wait} seconds." if wait < 120 else f"Too many {what}. Try again in {wait // 60 + 1} minutes.", 429, retry_after=wait)
            q.append(now)

    def reset(self, key: str) -> None:
        with self.lock:
            self.hits.pop(key, None)


limiter = RateLimiter()
