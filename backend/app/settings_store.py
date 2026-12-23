"""Administrator-editable service settings, stored in the database."""

import time
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .config import get_settings
from .models import AppSetting
from .security import decrypt, encrypt

GB = 1024**3


class ServiceSettings(BaseModel):
    registration_enabled: bool = True
    default_quota_gb: float = Field(20, ge=0.1, le=100000)
    max_upload_mb: int = Field(4096, ge=10, le=100000)
    max_duration_minutes: int = Field(240, ge=1, le=1440)
    max_clips_per_project: int = Field(20, ge=1, le=50)

    transcription_engine: Literal["local", "openai"] = "local"
    whisper_model: str = Field("", max_length=300, pattern=r"^[\w./\-:]*$")

    openai_model: str = Field("gpt-6-luna", max_length=100, pattern=r"^[\w.\-:]+$")
    anthropic_model: str = Field("claude-sonnet-5-6", max_length=100, pattern=r"^[\w.\-:]+$")

    render_crf: int = Field(20, ge=14, le=32)
    render_preset: Literal["ultrafast", "veryfast", "faster", "fast", "medium", "slow"] = "veryfast"
    render_max_fps: int = Field(30, ge=24, le=60)

    youtube_import_enabled: bool = False
    # Keep source videos this many days after a project finishes; 0 keeps them forever.
    retention_days: int = Field(0, ge=0, le=3650)

    buffer_client_id: str = Field("", max_length=200)


SECRET_KEYS = {"buffer_client_secret", "youtube_api_key"}

_cache: tuple[float, ServiceSettings] | None = None


def load(db: Session, fresh: bool = False) -> ServiceSettings:
    global _cache
    if not fresh and _cache and time.monotonic() - _cache[0] < 5:
        return _cache[1]
    rows = {r.key: r.value for r in db.query(AppSetting) if r.key in ServiceSettings.model_fields}
    s = ServiceSettings.model_validate(rows)
    env = get_settings()
    s.whisper_model = s.whisper_model or env.whisper_model
    s.buffer_client_id = s.buffer_client_id or env.buffer_client_id
    _cache = (time.monotonic(), s)
    return s


def save(db: Session, changes: dict[str, Any]) -> ServiceSettings:
    global _cache
    current = {r.key: r.value for r in db.query(AppSetting) if r.key in ServiceSettings.model_fields}
    validated = ServiceSettings.model_validate({**current, **changes})
    for k in changes:
        if k in ServiceSettings.model_fields:
            db.merge(AppSetting(key=k, value=getattr(validated, k)))
    db.commit()
    _cache = None
    return load(db, fresh=True)


def get_secret(db: Session, key: str) -> str:
    row = db.get(AppSetting, key)
    if row and row.value:
        return decrypt(row.value)["v"]
    return getattr(get_settings(), key, "")


def set_secret(db: Session, key: str, value: str) -> None:
    assert key in SECRET_KEYS
    db.merge(AppSetting(key=key, value=encrypt({"v": value}) if value else None))
    db.commit()
