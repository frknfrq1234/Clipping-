"""Tests run against a throwaway database and data directory. External services are replaced at the
HTTP layer, so the code under test is the real client code, retries and error handling included."""

import os
import tempfile
from pathlib import Path

ROOT = Path(tempfile.mkdtemp(prefix="viralclip-test-"))
os.environ.update({"ENVIRONMENT": "test", "DATA_DIR": str(ROOT / "data"), "SECRET_KEY": "test-secret-key-test-secret-key-test", "APP_URL": "https://testserver", "LOG_LEVEL": "ERROR", "COOKIE_SAMESITE": "lax"})
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{ROOT / 'test.db'}"
for k in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "BUFFER_CLIENT_ID", "SMTP_HOST", "BOOTSTRAP_ADMIN_EMAIL", "MCP_PUBLIC_URL", "YOUTUBE_API_KEY"):
    os.environ.pop(k, None)

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import settings_store  # noqa: E402
from app.api.deps import limiter  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402

PW = "correct-horse-battery"


@pytest.fixture(scope="session", autouse=True)
def _schema():
    cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
    Base.metadata.drop_all(engine)
    with engine.begin() as c:
        c.exec_driver_sql("DROP TABLE IF EXISTS alembic_version")
    command.upgrade(cfg, "head")  # the migrations themselves, not create_all


@pytest.fixture(autouse=True)
def _clean():
    yield
    limiter.hits.clear()
    settings_store._cache = None
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())


@pytest.fixture(scope="session")
def server():
    with TestClient(app, base_url="https://testserver") as c:
        yield c


def new_client(email: str) -> TestClient:
    c = TestClient(app, base_url="https://testserver")
    r = c.post("/api/auth/register", json={"email": email, "password": PW, "name": email.split("@")[0]})
    assert r.status_code == 201, r.text
    return c


@pytest.fixture
def admin(server):
    return new_client("admin@example.com")


@pytest.fixture
def client(admin):
    return new_client("maker@example.com")


@pytest.fixture
def other(client):
    return new_client("other@example.com")


@pytest.fixture
def db():
    with SessionLocal() as s:
        yield s


def err(r) -> str:
    return r.json()["error"]["code"]
