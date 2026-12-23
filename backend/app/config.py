"""Process configuration, read from environment variables.

Anything an administrator may want to change while the service is running lives in
``settings_store`` instead; the values here are deployment facts and secrets.
"""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = BACKEND_DIR / "assets"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(BACKEND_DIR / ".env",), extra="ignore", env_ignore_empty=True)

    environment: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"

    # Used to sign download links and to derive the encryption key for stored credentials.
    secret_key: str = ""
    # Optional separate Fernet key; derived from secret_key when empty.
    encryption_key: str = ""

    database_url: str = f"sqlite:///{BACKEND_DIR / 'data' / 'viralclip.db'}"

    # Public address of the web app. The API and MCP endpoints are proxied under it.
    app_url: str = "http://localhost:3000"
    # Public origin of the MCP/OAuth endpoints. Defaults to app_url.
    mcp_public_url: str = ""
    extra_allowed_origins: str = ""

    cookie_secure: bool = True
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    session_days: int = 30

    bootstrap_admin_email: str = ""
    bootstrap_admin_password: str = ""

    data_dir: Path = BACKEND_DIR / "data"
    storage_backend: Literal["local", "s3"] = "local"
    s3_bucket: str = ""
    s3_region: str = "us-east-1"
    s3_endpoint_url: str = ""
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""

    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"
    worker_concurrency: int = Field(default=1, ge=1, le=16)
    # Run a worker inside the API process. Handy for one-container installs; leave off at scale.
    embedded_worker: bool = False

    whisper_model: str = "small"
    whisper_device: str = "auto"
    whisper_compute_type: str = "int8"

    openai_api_key: str = ""
    anthropic_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    anthropic_base_url: str = "https://api.anthropic.com/v1"

    buffer_api_url: str = "https://api.buffer.com"
    buffer_upload_url: str = "https://uploads.buffer.com"
    buffer_auth_url: str = "https://auth.buffer.com"
    buffer_client_id: str = ""
    buffer_client_secret: str = ""

    youtube_api_key: str = ""

    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from: str = ""

    @field_validator("database_url")
    @classmethod
    def _psycopg3(cls, v: str) -> str:
        # Hosting providers hand out postgres:// or postgresql:// URLs; SQLAlchemy needs the driver.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix) :]
        return v

    @field_validator("app_url", "mcp_public_url")
    @classmethod
    def _no_trailing_slash(cls, v: str) -> str:
        return v.rstrip("/")

    @model_validator(mode="after")
    def _check(self):
        if not self.secret_key:
            if self.environment == "production":
                raise ValueError("SECRET_KEY must be set in production. Generate one with: openssl rand -hex 32")
            self.secret_key = "development-only-secret-key-do-not-deploy"  # noqa: S105
        if self.environment == "production" and len(self.secret_key) < 32:
            raise ValueError("SECRET_KEY must be at least 32 characters long.")
        if self.storage_backend == "s3" and not self.s3_bucket:
            raise ValueError("STORAGE_BACKEND=s3 needs S3_BUCKET.")
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SAMESITE=none requires COOKIE_SECURE=true.")
        return self

    @property
    def mcp_url(self) -> str:
        return self.mcp_public_url or self.app_url

    @property
    def allowed_origins(self) -> set[str]:
        extra = {o.strip().rstrip("/") for o in self.extra_allowed_origins.split(",") if o.strip()}
        return {self.app_url, *extra}

    @property
    def work_dir(self) -> Path:
        return self.data_dir / "work"

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.data_dir.mkdir(parents=True, exist_ok=True)
    s.work_dir.mkdir(parents=True, exist_ok=True)
    return s
