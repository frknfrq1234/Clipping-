"""The API server: uvicorn app.main:app"""

import contextlib
import logging
import threading
import time
import uuid

from fastapi import FastAPI, Request
from sqlalchemy import func, select, text
from starlette.responses import JSONResponse

from . import __version__, settings_store
from .api import admin, auth, clips, integrations, misc, projects, uploads
from .api import video as video_api
from .api.deps import client_ip, limiter
from .config import get_settings
from .db import SessionLocal
from .errors import AppError, install_handlers
from .events import configure_logging
from .models import User
from .security import check_password_strength, hash_password

log = logging.getLogger("viralclip.api")


def bootstrap_admin() -> None:
    s = get_settings()
    if not s.bootstrap_admin_email or not s.bootstrap_admin_password:
        return
    email = auth.norm_email(s.bootstrap_admin_email)
    with SessionLocal() as db:
        if db.scalar(select(User).where(User.email == email)):
            return  # never overwrite a password that may have been changed since
        check_password_strength(s.bootstrap_admin_password, email)
        db.add(User(email=email, name="Administrator", password_hash=hash_password(s.bootstrap_admin_password), role="admin"))
        db.commit()
        log.info("created the administrator account %s", email)


def create_app() -> FastAPI:
    s = get_settings()
    configure_logging()
    mcp_server = mcp_app = None
    try:
        from .mcp_server import build_app

        mcp_server, mcp_app = build_app()
    except ValueError as e:  # e.g. APP_URL is plain HTTP on a public host, which OAuth forbids
        log.warning("MCP server is off: %s (APP_URL=%s)", e, s.app_url)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI):
        bootstrap_admin()
        worker = thread = None
        if s.embedded_worker:
            from .worker import Worker

            worker = Worker()
            thread = threading.Thread(target=worker.run, name="worker", daemon=True)
            thread.start()
        async with mcp_server.session_manager.run() if mcp_server else contextlib.nullcontext():
            yield
        if worker:
            worker.stop.set()
            thread.join(30)

    app = FastAPI(title="ViralClip AI Studio API", version=__version__, lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
    install_handlers(app)

    @app.middleware("http")
    async def request_log(request: Request, call_next):
        rid = request.headers.get("x-request-id", "")[:32]
        request.state.request_id = rid if rid.isalnum() else uuid.uuid4().hex[:12]
        path = request.url.path
        if path == "/register" and request.method == "POST":  # open endpoint: anyone can register an OAuth client
            try:
                limiter.check(f"dcr:{client_ip(request)}", 30, 3600, "registrations")
            except AppError as e:
                return JSONResponse({"error": "temporarily_unavailable", "error_description": e.message}, 429)
        t0 = time.perf_counter()
        response = await call_next(request)
        ms = round((time.perf_counter() - t0) * 1000)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        if path.startswith("/api/") and "cache-control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        level = logging.WARNING if response.status_code >= 500 else logging.INFO if ms > 1000 or request.method != "GET" else logging.DEBUG
        log.log(level, "%s %s -> %s in %d ms", request.method, path, response.status_code, ms, extra={"request_id": request.state.request_id, "method": request.method, "path": path, "status": response.status_code, "ms": ms})
        return response

    @app.get("/api/health", tags=["general"])
    def health():
        """For load balancers. Reports only whether the API and its database answer."""
        try:
            with SessionLocal() as db:
                db.execute(text("select 1"))
        except Exception:
            log.exception("health check failed")
            return JSONResponse({"status": "error", "database": False}, 503)
        return {"status": "ok", "database": True}

    @app.get("/api/status", tags=["general"])
    def status():
        """What the sign-in page needs to know."""
        with SessionLocal() as db:
            cfg = settings_store.load(db)
            empty = not db.scalar(select(func.count()).select_from(User))
            return {"version": __version__, "first_run": empty, "registration_enabled": cfg.registration_enabled or empty, "email_enabled": bool(s.smtp_host), "workers_online": misc.workers_online(db), "max_upload_mb": cfg.max_upload_mb, "max_duration_minutes": cfg.max_duration_minutes, "max_clips": cfg.max_clips_per_project, "youtube_import": cfg.youtube_import_enabled, "mcp": bool(mcp_app)}

    for r in (auth.router, uploads.router, projects.router, clips.router, misc.router, integrations.router, admin.router, video_api.router):
        app.include_router(r)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def unknown(path: str):
        raise AppError("not_found", "There is no such endpoint.", 404)

    if mcp_app:
        app.mount("/", mcp_app)
    return app


app = create_app()
