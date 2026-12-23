import smtplib
from datetime import timedelta
from email.message import EmailMessage

from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from .. import settings_store
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError, NotFound
from ..events import log_event
from ..models import AuthSession, PasswordReset, User
from ..security import check_password_strength, hash_password, hash_token, new_token, verify_password
from . import views
from .deps import DB, CurrentUser, check_origin, client_ip, limiter, set_cookie, start_session

router = APIRouter(prefix="/api/auth", tags=["auth"])


def norm_email(v: str) -> str:
    try:
        return validate_email(v.strip(), check_deliverability=False).normalized.lower()
    except EmailNotValidError:
        raise ValueError("Enter a valid email address.") from None


class Register(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=300)
    name: str = Field("", max_length=120)

    _email = field_validator("email")(norm_email)

    @model_validator(mode="after")
    def _pw(self):
        check_password_strength(self.password, self.email)
        return self


class Login(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=300)


@router.post("/register", status_code=201)
def register(body: Register, request: Request, response: Response, db: DB):
    check_origin(request)
    limiter.check(f"reg:{client_ip(request)}", 10, 3600, "sign-ups from this address")
    first = not db.scalar(select(func.count()).select_from(User))
    if not first and not settings_store.load(db).registration_enabled:
        raise AppError("registration_closed", "New sign-ups are turned off. Ask the administrator for an account.", 403)
    # On a fresh install the first account runs the place (unless an admin was created from the environment).
    user = User(email=body.email, name=body.name.strip(), password_hash=hash_password(body.password), role="admin" if first else "user")
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise AppError("email_taken", "An account with this email already exists. Sign in instead.", 409) from None
    start_session(db, user, request, response)
    return views.user(user)


@router.post("/login")
def login(body: Login, request: Request, response: Response, db: DB):
    check_origin(request)
    email = body.email.strip().lower()
    limiter.check(f"login-ip:{client_ip(request)}", 30, 900, "sign-in attempts")
    limiter.check(f"login:{email}", 8, 900, "sign-in attempts for this account")
    user = db.scalar(select(User).where(User.email == email))
    if not verify_password(body.password, user.password_hash if user else None):
        raise AppError("bad_login", "The email or password is incorrect.", 401)
    if not user.is_active:
        raise AppError("account_disabled", "This account has been disabled. Contact the administrator.", 403)
    limiter.reset(f"login:{email}")
    start_session(db, user, request, response)
    return views.user(user)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DB, user: CurrentUser):
    db.execute(delete(AuthSession).where(AuthSession.id == request.state.session_id))
    db.commit()
    set_cookie(response, "", 0)


@router.get("/me")
def me(user: CurrentUser):
    return views.user(user)


class Profile(BaseModel):
    name: str | None = Field(None, max_length=120)
    ai_preference: str | None = Field(None, pattern="^(auto|openai|anthropic|both|builtin)$")
    default_duration: int | None = Field(None, ge=10, le=180)


@router.patch("/me")
def update_me(body: Profile, db: DB, user: CurrentUser):
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(user, k, v)
    db.commit()
    return views.user(user)


class ChangePassword(BaseModel):
    current: str = Field(max_length=300)
    new: str = Field(max_length=300)

    _new = field_validator("new")(check_password_strength)


@router.post("/password", status_code=204)
def change_password(body: ChangePassword, request: Request, db: DB, user: CurrentUser):
    limiter.check(f"pw:{user.id}", 8, 900)
    if not verify_password(body.current, user.password_hash):
        raise AppError("bad_password", "Your current password is incorrect.", 403)
    user.password_hash = hash_password(body.new)
    # Anyone signed in elsewhere with the old password is signed out.
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.id != request.state.session_id))
    db.commit()


@router.get("/sessions")
def sessions(request: Request, db: DB, user: CurrentUser):
    rows = db.scalars(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.expires_at > utcnow()).order_by(AuthSession.last_seen_at.desc()))
    return [{"id": s.id, "user_agent": s.user_agent, "ip": s.ip, "last_seen_at": views.iso(s.last_seen_at), "current": s.id == request.state.session_id} for s in rows]


@router.delete("/sessions/{sid}", status_code=204)
def end_session(sid: str, db: DB, user: CurrentUser):
    if not db.execute(delete(AuthSession).where(AuthSession.id == sid, AuthSession.user_id == user.id)).rowcount:
        raise NotFound("Session")
    db.commit()


# --- password reset ------------------------------------------------------------------------------------


def make_reset_link(db, user: User) -> str:
    token = new_token()
    db.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
    db.add(PasswordReset(user_id=user.id, token_hash=hash_token(token), expires_at=utcnow() + timedelta(hours=2)))
    db.commit()
    # In the fragment, so the token stays out of server logs and Referer headers.
    return f"{get_settings().app_url}/reset#{token}"


class Forgot(BaseModel):
    email: str = Field(max_length=320)


@router.post("/forgot", status_code=202)
def forgot(body: Forgot, request: Request, db: DB):
    check_origin(request)
    limiter.check(f"forgot:{client_ip(request)}", 6, 3600)
    s = get_settings()
    if not s.smtp_host:
        raise AppError("email_not_configured", "This server can't send email. Ask your administrator for a reset link; they can create one under Admin → Users.", 409)
    user = db.scalar(select(User).where(User.email == body.email.strip().lower(), User.is_active))
    if user:
        link = make_reset_link(db, user)
        msg = EmailMessage()
        msg["Subject"], msg["From"], msg["To"] = "Reset your ViralClip password", s.smtp_from or s.smtp_username, user.email
        msg.set_content(f"Someone asked to reset the password for your ViralClip account.\n\nOpen this link within two hours to choose a new one:\n{link}\n\nIf this wasn't you, ignore this email.")
        try:
            with (smtplib.SMTP_SSL if s.smtp_port == 465 else smtplib.SMTP)(s.smtp_host, s.smtp_port, timeout=20) as m:
                if s.smtp_port != 465:
                    m.starttls()
                if s.smtp_username:
                    m.login(s.smtp_username, s.smtp_password)
                m.send_message(msg)
        except (OSError, smtplib.SMTPException) as e:
            # Not reported to the visitor: that would reveal which addresses have accounts.
            log_event("error", "email", "smtp_failed", "A password reset email could not be sent.", exc=e, user_id=user.id)
    return {"message": "If that address has an account, a reset link is on its way."}


class Reset(BaseModel):
    token: str = Field(max_length=200)
    password: str = Field(max_length=300)

    _pw = field_validator("password")(check_password_strength)


@router.post("/reset", status_code=204)
def reset(body: Reset, request: Request, db: DB):
    check_origin(request)
    limiter.check(f"reset:{client_ip(request)}", 10, 3600)
    row = db.scalar(select(PasswordReset).where(PasswordReset.token_hash == hash_token(body.token)))
    if not row or row.used_at or row.expires_at < utcnow():
        raise AppError("bad_reset_link", "This reset link has expired or was already used. Request a new one.", 410)
    user = db.get(User, row.user_id)
    user.password_hash = hash_password(body.password)
    row.used_at = utcnow()
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    db.commit()
