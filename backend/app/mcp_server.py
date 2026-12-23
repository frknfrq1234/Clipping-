"""Remote MCP server for ChatGPT, Claude and other assistants (Streamable HTTP at /mcp).

Every call runs as the user who authorised it. There is deliberately no tool that publishes or
schedules anything: that always takes a person pressing a button in the web app.
"""

import time
from collections.abc import Callable
from datetime import timedelta
from typing import Annotated, Any, Literal

import anyio.to_thread
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken, AuthorizationCode, AuthorizationParams, AuthorizeError, RefreshToken, RegistrationError, TokenError
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from mcp.types import ToolAnnotations
from pydantic import Field
from sqlalchemy import or_, select, update

from . import __version__, queue, service
from .ai import providers
from .config import get_settings
from .db import SessionLocal, utcnow
from .errors import AppError
from .events import log_event
from .models import ApiToken, Clip, Job, Moment, OAuthClient, OAuthGrant, Project, Transcript, User
from .security import hash_token, new_token, sign_path

READ, WRITE = "clips:read", "clips:write"
ACCESS_TTL, REFRESH_TTL = timedelta(hours=1), timedelta(days=60)


def mcp_resource() -> str:
    return f"{get_settings().mcp_url}/mcp"


async def _db(fn: Callable, *a) -> Any:
    def run():
        with SessionLocal() as db:
            return fn(db, *a)

    return await anyio.to_thread.run_sync(run)


class Auth:
    """OAuth 2.1 authorization server backed by the app's own accounts, plus personal access tokens."""

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        row = await _db(lambda db: db.get(OAuthClient, client_id))
        return OAuthClientInformationFull.model_validate(row.data) if row else None

    async def register_client(self, info: OAuthClientInformationFull) -> None:
        for u in info.redirect_uris or []:
            if u.scheme != "https" and not (u.scheme == "http" and u.host in ("localhost", "127.0.0.1", "[::1]")):
                raise RegistrationError("invalid_redirect_uri", "Redirect URIs must use HTTPS, or HTTP on localhost.")
        if not info.redirect_uris:
            raise RegistrationError("invalid_redirect_uri", "At least one redirect URI is required.")
        info.scope = f"{READ} {WRITE}"
        info.client_name = (info.client_name or "")[:100]

        def save(db):
            db.add(OAuthClient(client_id=info.client_id, data=info.model_dump(mode="json")))
            db.commit()

        await _db(save)

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        if params.resource and params.resource.rstrip("/") not in (mcp_resource(), get_settings().mcp_url):
            raise AuthorizeError("invalid_target", f"This server only issues tokens for {mcp_resource()}.")

        def save(db):
            g = OAuthGrant(client_id=client.client_id, status="pending", scopes=[s for s in (params.scopes or [READ, WRITE]) if s in (READ, WRITE)] or [READ], params=params.model_dump(mode="json"), expires_at=utcnow() + timedelta(minutes=15))
            db.add(g)
            db.commit()
            return g.id

        # Nothing is granted yet: the signed-in user decides on the consent page.
        return f"{get_settings().app_url}/oauth/consent?request={await _db(save)}"

    async def load_authorization_code(self, client: OAuthClientInformationFull, code: str) -> AuthorizationCode | None:
        g = await _db(lambda db: db.scalar(select(OAuthGrant).where(OAuthGrant.code_hash == hash_token(code), OAuthGrant.status == "code", OAuthGrant.client_id == client.client_id)))
        if not g:
            return None
        p = AuthorizationParams.model_validate(g.params)
        return AuthorizationCode(code=code, scopes=g.scopes, expires_at=g.expires_at.timestamp(), client_id=g.client_id, code_challenge=p.code_challenge, redirect_uri=p.redirect_uri, redirect_uri_provided_explicitly=p.redirect_uri_provided_explicitly, resource=mcp_resource(), subject=g.user_id)

    def _issue(self, db, where, scopes: list[str] | None = None) -> OAuthToken:
        access, refresh, now = new_token("vca_"), new_token("vcr_"), utcnow()
        # The WHERE clause names the credential being spent, so it can be exchanged only once.
        g = db.scalar(select(OAuthGrant).where(*where))
        if not g:
            raise TokenError("invalid_grant", "This code or token was already used.")
        use = scopes or g.scopes
        n = db.execute(update(OAuthGrant).where(*where).values(status="active", code_hash=None, access_hash=hash_token(access), refresh_hash=hash_token(refresh), scopes=use, access_expires_at=now + ACCESS_TTL, expires_at=now + REFRESH_TTL)).rowcount
        db.commit()
        if n != 1:
            raise TokenError("invalid_grant", "This code or token was already used.")
        return OAuthToken(access_token=access, refresh_token=refresh, expires_in=int(ACCESS_TTL.total_seconds()), scope=" ".join(use))

    async def exchange_authorization_code(self, client: OAuthClientInformationFull, code: AuthorizationCode) -> OAuthToken:
        return await _db(self._issue, (OAuthGrant.code_hash == hash_token(code.code), OAuthGrant.status == "code"))

    async def load_refresh_token(self, client: OAuthClientInformationFull, token: str) -> RefreshToken | None:
        g = await _db(lambda db: db.scalar(select(OAuthGrant).where(OAuthGrant.refresh_hash == hash_token(token), OAuthGrant.status == "active", OAuthGrant.client_id == client.client_id)))
        return RefreshToken(token=token, client_id=g.client_id, scopes=g.scopes, expires_at=int(g.expires_at.timestamp()), resource=mcp_resource(), subject=g.user_id) if g else None

    async def exchange_refresh_token(self, client: OAuthClientInformationFull, token: RefreshToken, scopes: list[str]) -> OAuthToken:
        return await _db(self._issue, (OAuthGrant.refresh_hash == hash_token(token.token), OAuthGrant.status == "active"), scopes)

    async def load_access_token(self, token: str) -> AccessToken | None:
        return await _db(self._lookup, token)

    def _lookup(self, db, token: str) -> AccessToken | None:
        now, h = utcnow(), hash_token(token)
        if token.startswith("vcm_"):
            row = db.scalar(select(ApiToken).where(ApiToken.token_hash == h, or_(ApiToken.expires_at.is_(None), ApiToken.expires_at > now)))
            client, exp = "personal-token", row.expires_at if row else None
        else:
            row = db.scalar(select(OAuthGrant).where(OAuthGrant.access_hash == h, OAuthGrant.status == "active", OAuthGrant.access_expires_at > now))
            client, exp = (row.client_id, row.access_expires_at) if row else ("", None)
        if not row:
            return None
        user = db.get(User, row.user_id)
        if not user or not user.is_active:
            return None
        if not row.last_used_at or row.last_used_at < now - timedelta(minutes=1):
            row.last_used_at = now
            db.commit()
        # Both kinds of token are only ever issued for this server.
        return AccessToken(token=token, client_id=client, scopes=row.scopes, expires_at=int(exp.timestamp()) if exp else None, resource=mcp_resource(), subject=user.id)

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        def go(db):
            h = hash_token(token.token)
            for g in db.scalars(select(OAuthGrant).where(or_(OAuthGrant.access_hash == h, OAuthGrant.refresh_hash == h))):
                db.delete(g)
            db.commit()

        await _db(go)


# --- helpers ---------------------------------------------------------------------------------------------



async def _as_user(scope: str, fn: Callable, *args) -> Any:
    tok = get_access_token()
    if tok is None or not tok.subject:
        raise ToolError("Not authorised.")
    if scope not in tok.scopes:
        raise ToolError("This connection is read-only. Reconnect with permission to create clips.")

    def run():
        with SessionLocal() as db:
            user = db.get(User, tok.subject)
            if not user or not user.is_active:
                raise ToolError("This account is no longer active.")
            try:
                return fn(db, user, *args)
            except AppError as e:
                raise ToolError(e.message) from e
            except ToolError:
                raise
            except Exception as e:
                log_event("error", "mcp", "internal_error", f"{type(e).__name__} in an MCP tool", exc=e, user_id=user.id)
                raise ToolError("Something went wrong on the server. The error was logged.") from e

    return await anyio.to_thread.run_sync(run)


def _link(path: str) -> str:
    return get_settings().app_url + path


def _job(j: Job | None) -> dict | None:
    return {"job_id": j.id, "type": j.type, "status": j.status, "stage": j.stage, "percent": round(j.progress * 100), "error": j.error_message} if j else None


def _live(db, **f) -> Job | None:
    return db.scalar(select(Job).filter_by(**f).where(Job.status.in_(queue.LIVE)).order_by(Job.created_at.desc()).limit(1))


def _clip(db, c: Clip) -> dict[str, Any]:
    status = "outdated: edited since the last export" if service.is_stale(c) and c.status == "ready" else c.status
    return {"clip_id": c.id, "video_id": c.project_id, "title": c.title, "start_seconds": c.start, "end_seconds": c.end, "duration_seconds": round(c.end - c.start, 1), "score": c.score, "reason": c.reason, "status": status, "error": c.error_message, "exported": bool(c.output_key), "job": _job(_live(db, clip_id=c.id, type="render")), "edit_url": _link(f"/clips/{c.id}")}


def _video(db, p: Project) -> dict[str, Any]:
    return {"video_id": p.id, "title": p.title, "duration_seconds": p.duration, "status": p.status, "transcript": p.transcript_status, "error": p.error_message, "note": p.notice, "job": _job(_live(db, project_id=p.id, type="process")), "url": _link(f"/projects/{p.id}")}


# --- tools --------------------------------------------------------------------------------------------------

VideoId = Annotated[str, Field(description="Video ID from list_videos", max_length=64)]
ClipId = Annotated[str, Field(description="Clip ID from list_generated_clips", max_length=64)]
RO = ToolAnnotations(read_only_hint=True, open_world_hint=False)
RW = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False)

INSTRUCTIONS = """ViralClip AI Studio turns the user's long videos into short vertical clips.
Typical flow: list_videos, then find_viral_moments, then create_clip, then get_processing_status until the clip is ready, then export_clip for a download link.
Work happens in the background and can take minutes; report real status, and never say a clip is finished before its status is "ready".
Nothing here can publish or schedule posts. The user does that in the ViralClip web app."""


def build_server() -> MCPServer:
    s = get_settings()
    server = MCPServer(
        name="viralclip", title="ViralClip AI Studio", version=__version__, instructions=INSTRUCTIONS, auth_server_provider=Auth(),
        auth=AuthSettings(
            issuer_url=s.mcp_url, resource_server_url=mcp_resource(), required_scopes=[READ], scopes_supported=[READ, WRITE], validate_token_resource=True,
            client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=[READ, WRITE], default_scopes=[READ, WRITE]), revocation_options=RevocationOptions(enabled=True),
        ),
    )  # fmt: skip

    @server.tool(title="List videos", annotations=RO)
    async def list_videos(limit: Annotated[int, Field(ge=1, le=50)] = 20) -> dict[str, Any]:
        """List the user's videos, newest first, with processing status. Use this to find a video_id."""

        def go(db, user):
            rows = db.scalars(select(Project).where(Project.user_id == user.id).order_by(Project.created_at.desc()).limit(limit))
            return {"videos": [_video(db, p) for p in rows], "upload_url": _link("/new")}

        return await _as_user(READ, go)

    @server.tool(title="Analyse a video", annotations=RW)
    async def analyse_video(
        video_id: VideoId,
        clip_length_seconds: Annotated[int, Field(ge=10, le=180, description="Target clip length")] = 60,
        max_clips: Annotated[int, Field(ge=1, le=20)] = 5,
        focus: Annotated[str, Field(max_length=300, description="Optional topic or kind of moment to look for")] = "",
        create_clips: Annotated[bool, Field(description="Also create and export a clip for each moment found")] = False,
    ) -> dict[str, Any]:
        """Transcribe a video that is already in ViralClip (if needed) and look for its strongest moments. Runs in the background: poll get_processing_status, then read find_viral_moments. New videos must be added by the user in the web app."""

        def go(db, user):
            p = service.get_project(db, user, video_id)
            if p.status in ("queued", "processing"):
                return {"started": False, "message": "This video is already being processed.", **_video(db, p)}
            providers.choose(db, user, p.options.get("provider"))
            p.options = {**p.options, "target_duration": clip_length_seconds, "clip_count": max_clips, "focus": focus, "auto_create": create_clips}
            db.commit()
            service.enqueue_process(db, p, redo_analysis=True)
            return {"started": True, **_video(db, p)}

        return await _as_user(WRITE, go)

    @server.tool(title="Find viral moments", annotations=RO)
    async def find_viral_moments(video_id: VideoId, include_transcript: Annotated[bool, Field(description="Also return the timestamped transcript, so you can pick moments yourself")] = False, transcript_from_seconds: Annotated[float, Field(ge=0)] = 0) -> dict[str, Any]:
        """Return the moments ViralClip found in an analysed video, with timestamps, scores and reasons. With include_transcript, also returns up to about 30,000 characters of transcript starting at transcript_from_seconds."""

        def go(db, user):
            p = service.get_project(db, user, video_id)
            rows = db.scalars(select(Moment).where(Moment.project_id == p.id).order_by(Moment.score.desc()))
            out = {**_video(db, p), "moments": [{"start_seconds": m.start, "end_seconds": m.end, "score": m.score, "category": m.category, "title": m.title, "hook": m.hook, "reason": m.reason, "found_by": m.provider} for m in rows]}
            if include_transcript:
                t, lines, n, nxt = db.get(Transcript, p.id), [], 0, None
                for g in t.segments if t else []:
                    if g["e"] <= transcript_from_seconds:
                        continue
                    if n > 30_000:
                        nxt = g["s"]
                        break
                    lines.append({"start": g["s"], "end": g["e"], "text": g["text"]})
                    n += len(g["text"])
                out |= {"transcript": lines, "transcript_continues_at_seconds": nxt}
            return out

        return await _as_user(READ, go)

    @server.tool(title="Create a clip", annotations=RW)
    async def create_clip(
        video_id: VideoId,
        start_seconds: Annotated[float, Field(ge=0)],
        end_seconds: Annotated[float, Field(gt=0)],
        title: Annotated[str, Field(max_length=200)] = "",
        hook_text: Annotated[str, Field(max_length=120, description="On-screen opening text")] = "",
    ) -> dict[str, Any]:
        """Create a vertical 9:16 clip (3 to 180 seconds) from a section of a processed video and start rendering it with captions. Poll get_processing_status for the result."""

        def go(db, user):
            p = service.get_project(db, user, video_id)
            style = None
            if hook_text:
                style = {**(p.options.get("style") or {}), "hook": {"text": hook_text}}
            c = service.create_clip(db, p, start=start_seconds, end=end_seconds, title=title, origin="mcp", style=style)
            service.enqueue_render(db, c)
            return _clip(db, c)

        return await _as_user(WRITE, go)

    @server.tool(title="List generated clips", annotations=RO)
    async def list_generated_clips(video_id: Annotated[str | None, Field(description="Limit to one video")] = None, limit: Annotated[int, Field(ge=1, le=100)] = 30) -> dict[str, Any]:
        """List the user's clips with their status, timestamps, scores and edit links."""

        def go(db, user):
            q = select(Clip).where(Clip.user_id == user.id)
            if video_id:
                q = q.where(Clip.project_id == service.get_project(db, user, video_id).id)
            return {"clips": [_clip(db, c) for c in db.scalars(q.order_by(Clip.created_at.desc()).limit(limit))]}

        return await _as_user(READ, go)

    @server.tool(title="Get processing status", annotations=RO)
    async def get_processing_status(video_id: Annotated[str | None, Field(description="Video to check")] = None, clip_id: Annotated[str | None, Field(description="Clip to check")] = None) -> dict[str, Any]:
        """Real progress of a video or clip. With neither ID, lists every job that is currently waiting or running."""

        def go(db, user):
            if clip_id:
                return _clip(db, service.get_clip(db, user, clip_id))
            if video_id:
                return _video(db, service.get_project(db, user, video_id))
            return {"active_jobs": [{**_job(j), "video_id": j.project_id, "clip_id": j.clip_id} for j in db.scalars(select(Job).where(Job.user_id == user.id, Job.status.in_(queue.LIVE)).order_by(Job.created_at).limit(50))]}

        return await _as_user(READ, go)

    @server.tool(title="Generate a social caption", annotations=ToolAnnotations(read_only_hint=False, destructive_hint=True, idempotent_hint=False, open_world_hint=False))
    async def generate_social_caption(clip_id: ClipId, platform: Literal["youtube", "instagram", "facebook", "tiktok", "all"] = "all", instructions: Annotated[str, Field(max_length=500, description="Tone, language or points to include")] = "") -> dict[str, Any]:
        """Write a title, description, hashtags, hook and platform captions for a clip, using the user's configured AI provider. Saves them on the clip, replacing the previous text. Does not publish anything."""

        def go(db, user):
            c = service.get_clip(db, user, clip_id)
            out = service.write_social(db, user, c, instructions)
            res = {"clip_id": c.id, "title": out["title"], "description": out["description"], "hashtags": out["hashtags"], "hook": out["hook"], "written_by": providers.NAMES.get(out["source"], out["source"])}
            return {**res, "captions": {p: out[p] for p in (("youtube", "instagram", "facebook", "tiktok") if platform == "all" else (platform,))}, "edit_url": _link(f"/clips/{c.id}?tab=social")}

        return await _as_user(WRITE, go)

    @server.tool(title="Export a clip", annotations=RW)
    async def export_clip(clip_id: ClipId) -> dict[str, Any]:
        """Get a download link for a finished clip, valid for one hour. If the clip hasn't been rendered, or was edited since, starts the export and returns its status instead of a link."""

        def go(db, user):
            c = service.get_clip(db, user, clip_id)
            if c.output_key and not service.is_stale(c):
                m = c.output_meta or {}
                return {"ready": True, "download_url": _link(f"/api/shared/clips/{c.id}?{sign_path(f'clip:{c.id}')}"), "link_expires_at": int(time.time()) + 3600, "format": "MP4", "resolution": f"{m.get('width')}x{m.get('height')}", "size_bytes": c.size_bytes, **_clip(db, c)}
            tok = get_access_token()
            if WRITE not in tok.scopes:
                raise ToolError("This clip isn't exported yet, and this connection is read-only.")
            service.enqueue_render(db, c)
            return {"ready": False, "message": "The export has started. Check get_processing_status, then call export_clip again.", **_clip(db, c)}

        return await _as_user(READ, go)

    return server


def build_app():
    s = get_settings()
    server = build_server()
    app = server.streamable_http_app(
        stateless_http=True, json_response=True,
        # Every request needs a bearer token, and the reverse proxy rewrites Host, so only Origin is checked.
        transport_security=TransportSecuritySettings(validate_host=False, allowed_origins=[*s.allowed_origins, s.mcp_url, "https://chatgpt.com", "https://claude.ai"]),
    )  # fmt: skip
    return server, app


