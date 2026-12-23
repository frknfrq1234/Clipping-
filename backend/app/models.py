from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, UTCDateTime, utcnow


def new_id() -> str:
    return uuid.uuid4().hex


def _pk():
    return mapped_column(String(32), primary_key=True, default=new_id)


def _user_fk(nullable=False, **kw):
    return mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=nullable, index=True, **kw)


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = _pk()
    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str] = mapped_column(String(120), default="")
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(16), default="user")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    quota_bytes: Mapped[int | None] = mapped_column(BigInteger)
    # auto | openai | anthropic | both | builtin
    ai_preference: Mapped[str] = mapped_column(String(16), default="auto")
    default_duration: Mapped[int] = mapped_column(Integer, default=60)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class AuthSession(Base):
    __tablename__ = "auth_sessions"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_agent: Mapped[str] = mapped_column(String(300), default="")
    ip: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class PasswordReset(Base):
    __tablename__ = "password_resets"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class ApiToken(Base):
    """Personal access token for MCP clients that accept a static bearer token."""

    __tablename__ = "api_tokens"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    name: Mapped[str] = mapped_column(String(80))
    prefix: Mapped[str] = mapped_column(String(16))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    scopes: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class OAuthClient(Base):
    __tablename__ = "oauth_clients"
    client_id: Mapped[str] = mapped_column(String(300), primary_key=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class OAuthGrant(Base):
    """One authorization, from the pending consent screen through to live tokens."""

    __tablename__ = "oauth_grants"
    id: Mapped[str] = _pk()
    client_id: Mapped[str] = mapped_column(ForeignKey("oauth_clients.client_id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str | None] = _user_fk(nullable=True)
    # pending -> code -> active | revoked
    status: Mapped[str] = mapped_column(String(12), default="pending")
    params: Mapped[dict[str, Any]] = mapped_column(JSON)
    scopes: Mapped[list[str]] = mapped_column(JSON, default=list)
    code_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    access_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    refresh_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    access_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Credential(Base):
    """An encrypted third-party credential. user_id NULL means platform-wide."""

    __tablename__ = "credentials"
    __table_args__ = (UniqueConstraint("owner_key", "provider"),)
    id: Mapped[str] = _pk()
    user_id: Mapped[str | None] = _user_fk(nullable=True)
    owner_key: Mapped[str] = mapped_column(String(32))  # user id, or "platform"; NULLs would defeat the constraint
    provider: Mapped[str] = mapped_column(String(20))
    kind: Mapped[str] = mapped_column(String(12), default="api_key")
    secret_enc: Mapped[str] = mapped_column(Text)
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(12), default="untested")
    last_error: Mapped[str | None] = mapped_column(Text)
    last_checked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class OAuthState(Base):
    """Short-lived state + PKCE verifier for an outgoing OAuth flow (Buffer)."""

    __tablename__ = "oauth_states"
    state_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = _user_fk()
    provider: Mapped[str] = mapped_column(String(20))
    verifier_enc: Mapped[str] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class Upload(Base):
    __tablename__ = "uploads"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    filename: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(BigInteger)
    received: Mapped[int] = mapped_column(BigInteger, default=0)
    fingerprint: Mapped[str] = mapped_column(String(80), default="")
    # receiving | complete | consumed
    status: Mapped[str] = mapped_column(String(12), default="receiving")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Project(Base):
    __tablename__ = "projects"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    title: Mapped[str] = mapped_column(String(300))
    source_type: Mapped[str] = mapped_column(String(12))  # upload | youtube
    source_url: Mapped[str | None] = mapped_column(String(500))
    youtube_id: Mapped[str | None] = mapped_column(String(16))
    author: Mapped[str | None] = mapped_column(String(200))
    remote_thumbnail: Mapped[str | None] = mapped_column(String(500))
    # awaiting_source | queued | processing | ready | failed | cancelled
    status: Mapped[str] = mapped_column(String(20), default="queued", index=True)
    # pending | processing | ready | no_speech | skipped | failed
    transcript_status: Mapped[str] = mapped_column(String(16), default="pending")
    error_code: Mapped[str | None] = mapped_column(String(60))
    error_message: Mapped[str | None] = mapped_column(Text)
    notice: Mapped[str | None] = mapped_column(Text)
    duration: Mapped[float | None] = mapped_column(Float)
    media: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    fingerprint: Mapped[str] = mapped_column(String(80), default="")
    source_key: Mapped[str | None] = mapped_column(String(300))
    proxy_key: Mapped[str | None] = mapped_column(String(300))
    thumb_key: Mapped[str | None] = mapped_column(String(300))
    audio_key: Mapped[str | None] = mapped_column(String(300))
    signals: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    options: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # Names of finished pipeline steps, so a retry resumes instead of starting again.
    steps_done: Mapped[list[str]] = mapped_column(JSON, default=list)
    analysis_provider: Mapped[str | None] = mapped_column(String(40))
    analysis_note: Mapped[str | None] = mapped_column(Text)
    processing_seconds: Mapped[float] = mapped_column(Float, default=0)
    rights_confirmed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    clips: Mapped[list[Clip]] = relationship(back_populates="project", cascade="all, delete-orphan", passive_deletes=True)


class Transcript(Base):
    __tablename__ = "transcripts"
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    language: Mapped[str | None] = mapped_column(String(16))
    engine: Mapped[str] = mapped_column(String(80), default="")
    words: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    segments: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # Finished chunks of an in-progress transcription, for resuming after a crash.
    partial: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class Moment(Base):
    __tablename__ = "moments"
    id: Mapped[str] = _pk()
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    start: Mapped[float] = mapped_column(Float)
    end: Mapped[float] = mapped_column(Float)
    score: Mapped[int] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200))
    hook: Mapped[str] = mapped_column(String(200), default="")
    reason: Mapped[str] = mapped_column(Text, default="")
    provider: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Clip(Base):
    __tablename__ = "clips"
    id: Mapped[str] = _pk()
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str] = _user_fk()
    moment_id: Mapped[str | None] = mapped_column(ForeignKey("moments.id", ondelete="SET NULL"))
    origin: Mapped[str] = mapped_column(String(12), default="ai")  # ai | manual | assistant | mcp
    title: Mapped[str] = mapped_column(String(200))
    start: Mapped[float] = mapped_column(Float)
    end: Mapped[float] = mapped_column(Float)
    score: Mapped[int | None] = mapped_column(Integer)
    category: Mapped[str | None] = mapped_column(String(40))
    reason: Mapped[str | None] = mapped_column(Text)
    words: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    style: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    social: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    reframe: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    # draft | rendering | ready | failed. "ready" says an MP4 exists; rendered_hash says whether it is current.
    status: Mapped[str] = mapped_column(String(12), default="draft")
    error_code: Mapped[str | None] = mapped_column(String(60))
    error_message: Mapped[str | None] = mapped_column(Text)
    output_key: Mapped[str | None] = mapped_column(String(300))
    output_meta: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    rendered_hash: Mapped[str | None] = mapped_column(String(64))
    preview_key: Mapped[str | None] = mapped_column(String(300))
    preview_hash: Mapped[str | None] = mapped_column(String(64))
    thumb_key: Mapped[str | None] = mapped_column(String(300))
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)

    project: Mapped[Project] = relationship(back_populates="clips")


class MusicTrack(Base):
    __tablename__ = "music_tracks"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    name: Mapped[str] = mapped_column(String(200))
    license_note: Mapped[str] = mapped_column(String(500))
    key: Mapped[str] = mapped_column(String(300))
    duration: Mapped[float] = mapped_column(Float)
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        # At most one live job per dedupe key: the database itself prevents duplicates.
        Index(
            "uq_jobs_live_dedupe",
            "dedupe_key",
            unique=True,
            postgresql_where=text("status IN ('queued','running')"),
            sqlite_where=text("status IN ('queued','running')"),
        ),
        Index("ix_jobs_claim", "status", "run_after"),
    )
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    clip_id: Mapped[str | None] = mapped_column(ForeignKey("clips.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(20))  # process | render | preview | publish
    dedupe_key: Mapped[str] = mapped_column(String(120))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # queued | running | succeeded | failed | cancelled
    status: Mapped[str] = mapped_column(String(12), default="queued")
    priority: Mapped[int] = mapped_column(Integer, default=0)
    stage: Mapped[str] = mapped_column(String(120), default="Waiting for a worker")
    progress: Mapped[float] = mapped_column(Float, default=0)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    error_code: Mapped[str | None] = mapped_column(String(60))
    error_message: Mapped[str | None] = mapped_column(Text)
    locked_by: Mapped[str | None] = mapped_column(String(120))
    heartbeat_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    run_after: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class SocialPost(Base):
    __tablename__ = "social_posts"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    clip_id: Mapped[str | None] = mapped_column(ForeignKey("clips.id", ondelete="SET NULL"), index=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    channel_id: Mapped[str] = mapped_column(String(64))
    channel_name: Mapped[str] = mapped_column(String(200), default="")
    service: Mapped[str] = mapped_column(String(40), default="")
    text: Mapped[str] = mapped_column(Text, default="")
    title: Mapped[str] = mapped_column(String(200), default="")
    mode: Mapped[str] = mapped_column(String(20), default="addToQueue")
    due_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    scheduling_type: Mapped[str] = mapped_column(String(16), default="automatic")
    options: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # pending | uploading | submitting | confirmed | failed | unknown
    status: Mapped[str] = mapped_column(String(12), default="pending")
    buffer_status: Mapped[str | None] = mapped_column(String(30))
    buffer_post_id: Mapped[str | None] = mapped_column(String(64))
    buffer_asset_id: Mapped[str | None] = mapped_column(String(64))
    asset_uploaded_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    error_message: Mapped[str | None] = mapped_column(Text)
    confirmed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ChatMessage(Base):
    __tablename__ = "chat_messages"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(12))
    content: Mapped[str] = mapped_column(Text)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class UsageEvent(Base):
    __tablename__ = "usage_events"
    id: Mapped[str] = _pk()
    user_id: Mapped[str] = _user_fk()
    kind: Mapped[str] = mapped_column(String(24), index=True)  # ai | transcribe | render | process
    provider: Mapped[str] = mapped_column(String(40), default="")
    model: Mapped[str] = mapped_column(String(80), default="")
    seconds: Mapped[float] = mapped_column(Float, default=0)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class EventLog(Base):
    """Errors, warnings and administrator actions, readable from the admin panel."""

    __tablename__ = "event_logs"
    id: Mapped[str] = _pk()
    level: Mapped[str] = mapped_column(String(10), index=True)  # error | warning | audit
    source: Mapped[str] = mapped_column(String(60))
    code: Mapped[str] = mapped_column(String(60), default="")
    message: Mapped[str] = mapped_column(Text)
    detail: Mapped[str | None] = mapped_column(Text)
    user_id: Mapped[str | None] = mapped_column(String(32))
    job_id: Mapped[str | None] = mapped_column(String(32))
    request_id: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class WorkerNode(Base):
    __tablename__ = "worker_nodes"
    id: Mapped[str] = mapped_column(String(120), primary_key=True)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    active_jobs: Mapped[int] = mapped_column(Integer, default=0)
    concurrency: Mapped[int] = mapped_column(Integer, default=1)
    info: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
