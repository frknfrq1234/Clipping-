import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

log = logging.getLogger("viralclip.api")


class AppError(Exception):
    """An expected failure with a stable code and a message that is safe to show to the user."""

    def __init__(self, code: str, message: str, status: int = 400, *, retryable: bool = False, retry_after: int | None = None, data: dict | None = None):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status
        self.retryable, self.retry_after, self.data = retryable, retry_after, data


class NotFound(AppError):
    def __init__(self, what: str = "Item"):
        super().__init__("not_found", f"{what} not found.", 404)


def _body(code, message, request, **extra):
    return {"error": {"code": code, "message": message, "request_id": getattr(request.state, "request_id", None), **extra}}


def install_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError):
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
        extra = {"data": exc.data} if exc.data else {}
        return JSONResponse(_body(exc.code, exc.message, request, **extra), exc.status, headers=headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        fields = {}
        for e in exc.errors():
            loc = [str(p) for p in e["loc"] if p not in ("body", "query", "path")]
            fields[".".join(loc) or "request"] = e["msg"].removeprefix("Value error, ").replace("Input should be", "must be")
        name, first = next(iter(fields.items()), ("request", "Invalid input."))
        return JSONResponse(_body("invalid_input", f"{name.replace('_', ' ').capitalize()}: {first}", request, fields=fields), 422)

    @app.exception_handler(HTTPException)
    async def _http(request: Request, exc: HTTPException):
        return JSONResponse(_body(f"http_{exc.status_code}", str(exc.detail), request), exc.status_code, headers=exc.headers)

    @app.exception_handler(Exception)
    async def _unexpected(request: Request, exc: Exception):
        from .events import log_event

        rid = getattr(request.state, "request_id", None) or uuid.uuid4().hex[:12]
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        log_event("error", "api", "internal_error", f"{type(exc).__name__} on {request.method} {request.url.path}", exc=exc, request_id=rid)
        return JSONResponse(_body("internal_error", "Something went wrong on our side. The error was logged.", request), 500)
