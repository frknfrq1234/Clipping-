"""Buffer: GraphQL API for channels and posts, and the tus upload service for video files.

https://developers.buffer.com/guides/hosting-media.html
https://developers.buffer.com/guides/posts-and-scheduling.html
"""

import base64
import hashlib
import logging
import secrets
import time
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from urllib.parse import urljoin

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import settings_store
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError
from ..models import Credential
from ..security import decrypt, encrypt

log = logging.getLogger("viralclip.buffer")
SCOPES = "posts:read posts:write account:read assets:read assets:write offline_access"
PART = 48 * 1024 * 1024  # each request must stay under 100 MB
MAX_VIDEO = 1024**3
RECONNECT = "Reconnect Buffer in Settings."
YOUTUBE_CATEGORIES = {"1": "Film & Animation", "2": "Autos & Vehicles", "10": "Music", "15": "Pets & Animals", "17": "Sports", "19": "Travel & Events", "20": "Gaming", "22": "People & Blogs", "23": "Comedy", "24": "Entertainment", "25": "News & Politics", "26": "Howto & Style", "27": "Education", "28": "Science & Technology", "29": "Nonprofits & Activism"}


class AmbiguousSubmit(Exception):
    """The request may or may not have reached Buffer."""


def credential(db: Session, user_id: str) -> Credential | None:
    return db.scalar(select(Credential).where(Credential.owner_key == user_id, Credential.provider == "buffer"))


# --- OAuth (for installs whose administrator registered a Buffer app) ---------------------------------


def oauth_configured(db: Session) -> bool:
    return bool(settings_store.load(db).buffer_client_id)


def redirect_uri() -> str:
    return f"{get_settings().app_url}/api/buffer/callback"


def authorize_url(client_id: str, state: str, verifier: str) -> str:
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    q = httpx.QueryParams(client_id=client_id, redirect_uri=redirect_uri(), response_type="code", scope=SCOPES, state=state, code_challenge=challenge, code_challenge_method="S256", prompt="consent")
    return f"{get_settings().buffer_auth_url}/auth?{q}"


def new_verifier() -> str:
    return secrets.token_urlsafe(48)


def _token_request(db: Session, **form) -> dict:
    data = {"client_id": settings_store.load(db).buffer_client_id, **form}
    if secret := settings_store.get_secret(db, "buffer_client_secret"):
        data["client_secret"] = secret
    try:
        r = httpx.post(f"{get_settings().buffer_auth_url}/token", data=data, timeout=30)
    except httpx.TransportError as e:
        raise AppError("buffer_unreachable", "Could not reach Buffer to sign in. Try again in a moment.", 502, retryable=True) from e
    if not r.is_success:
        try:
            why = r.json().get("error_description") or r.json().get("error")
        except ValueError:
            why = f"HTTP {r.status_code}"
        raise AppError("buffer_auth_failed", f"Buffer refused the sign-in: {why}. {RECONNECT}", 409)
    return r.json()


def exchange_code(db: Session, code: str, verifier: str) -> dict:
    return _pack(_token_request(db, grant_type="authorization_code", code=code, redirect_uri=redirect_uri(), code_verifier=verifier))


def _pack(t: dict) -> dict:
    return {"token": t["access_token"], "refresh": t.get("refresh_token"), "expires_at": time.time() + int(t.get("expires_in", 3600)), "scope": t.get("scope", "")}


def access_token(db: Session, cred: Credential) -> str:
    sec = decrypt(cred.secret_enc)
    if cred.kind != "oauth":
        return sec["key"]
    if sec["expires_at"] > time.time() + 120:
        return sec["token"]
    # Refresh tokens are single-use and reuse revokes the whole grant, so refresh under a row lock.
    locked = db.scalar(select(Credential).where(Credential.id == cred.id).with_for_update().execution_options(populate_existing=True))
    sec = decrypt(locked.secret_enc)
    if sec["expires_at"] <= time.time() + 120:
        if not sec.get("refresh"):
            raise AppError("buffer_expired", f"Your Buffer sign-in expired. {RECONNECT}", 409)
        try:
            new = _pack(_token_request(db, grant_type="refresh_token", refresh_token=sec["refresh"]))
        except AppError as e:
            if e.code == "buffer_auth_failed":
                locked.status, locked.last_error = "error", e.message
                db.commit()
            raise
        new["refresh"] = new["refresh"] or sec["refresh"]
        locked.secret_enc = encrypt(new)
        sec = new
    db.commit()
    return sec["token"]


# --- API -------------------------------------------------------------------------------------------------


class Buffer:
    def __init__(self, token: str):
        self.h = {"Authorization": f"Bearer {token}"}
        self.env = get_settings()

    def gql(self, query: str, variables: dict | None = None, *, mutation: bool = False) -> dict:
        try:
            r = httpx.post(self.env.buffer_api_url, headers=self.h, json={"query": query, "variables": variables or {}}, timeout=httpx.Timeout(60, connect=15))
        except (httpx.ConnectError, httpx.ConnectTimeout) as e:
            raise AppError("buffer_unreachable", "Could not reach Buffer. Check the connection and try again.", 502, retryable=True) from e
        except httpx.TransportError as e:
            if mutation:
                raise AmbiguousSubmit from e
            raise AppError("buffer_unreachable", "The connection to Buffer dropped. Try again.", 502, retryable=True) from e
        if r.status_code >= 500 and mutation:
            raise AmbiguousSubmit
        self._check(r)
        body = r.json()
        if errs := body.get("errors"):
            code = str((errs[0].get("extensions") or {}).get("code", ""))
            msg = str(errs[0].get("message", "unknown error"))
            if code in ("UNAUTHORIZED", "UNAUTHENTICATED"):
                raise AppError("buffer_auth_failed", f"Buffer rejected the saved credentials. {RECONNECT}", 409)
            if code == "FORBIDDEN":
                raise AppError("buffer_forbidden", f"Your Buffer key isn't allowed to do this: {msg}. Create a key that includes the posts, account and assets permissions.", 409)
            if code == "RATE_LIMIT_EXCEEDED":
                raise AppError("buffer_rate_limited", "Buffer's request limit for your plan has been reached. Try again later.", 429, retry_after=900)
            raise AppError("buffer_error", f"Buffer returned an error: {msg[:300]}", 502)
        return body.get("data") or {}

    def _check(self, r: httpx.Response) -> None:
        if r.is_success:
            return
        try:
            j = r.json()
        except ValueError:
            j = {}
        if r.status_code == 401:
            raise AppError("buffer_auth_failed", f"Buffer rejected the saved credentials: the key is wrong, expired or revoked. {RECONNECT}", 409)
        if r.status_code == 403:
            missing = ", ".join(j.get("requiredScopes", [])) if isinstance(j, dict) else ""
            raise AppError("buffer_forbidden", f"Your Buffer key is missing a permission{f' ({missing})' if missing else ''}. In Buffer, go to Settings → API and create a key that includes assets:read, assets:write, posts:read, posts:write and account:read.", 409)
        if r.status_code == 429:
            wait = int(float(r.headers.get("retry-after", 60)))
            raise AppError("buffer_rate_limited", f"Buffer is limiting requests. Try again in about {max(1, wait // 60)} minute(s).", 429, retry_after=wait)
        msg = (j.get("error") if isinstance(j, dict) and isinstance(j.get("error"), str) else r.text)[:240]
        if r.status_code in (413, 415, 422):
            raise AppError("buffer_media_rejected", f"Buffer could not accept this video: {msg}", 422)
        raise AppError("buffer_error", f"Buffer returned an error (HTTP {r.status_code}): {msg}", 502, retryable=r.status_code >= 500)

    def account(self) -> dict:
        return self.gql("query { account { id email organizations { id name } } }").get("account") or {}

    def channels(self, org_id: str) -> list[dict]:
        q = """query Channels($org: OrganizationId!) {
          channels(input: { organizationId: $org }) {
            id name displayName service type avatar isDisconnected isLocked isQueuePaused hasActiveMemberDevice
          }
        }"""
        return [{**c, "organizationId": org_id} for c in self.gql(q, {"org": org_id}).get("channels") or []]

    def upload(self, path: Path, filename: str, org_id: str, progress: Callable[[float], None], cancelled: Callable[[], bool]) -> dict:
        """tus 1.0 upload. Returns the asset only once Buffer reports it stored."""
        size = path.stat().st_size
        if size > MAX_VIDEO:
            raise AppError("buffer_media_rejected", "Buffer accepts videos up to 1 GB, and this clip is larger. Download it and post it directly.", 413)
        b64 = lambda s: base64.b64encode(s.encode()).decode()  # noqa: E731
        base = {**self.h, "Tus-Resumable": "1.0.0"}
        url = f"{self.env.buffer_upload_url}/uploads"
        timeout = httpx.Timeout(300, connect=15)
        with httpx.Client(timeout=timeout) as c, path.open("rb") as f:
            try:
                r = c.post(url, headers={**base, "Upload-Length": str(size), "Upload-Metadata": f"filename {b64(filename)},organizationId {b64(org_id)}"})
            except httpx.TransportError as e:
                raise AppError("buffer_unreachable", "Could not reach Buffer's upload service. Check the connection and try again.", 502, retryable=True) from e
            self._check(r)
            loc = r.headers.get("location")
            if not loc:
                raise AppError("buffer_error", "Buffer accepted the upload request but didn't say where to send the file.", 502, retryable=True)
            loc = urljoin(url, loc)
            if httpx.URL(loc).host != httpx.URL(url).host:  # never send the token to another host
                raise AppError("buffer_error", "Buffer returned an unexpected upload address.", 502)
            offset, failures = 0, 0
            while True:
                if cancelled():
                    raise AppError("cancelled", "Upload cancelled.", 499)
                f.seek(offset)
                try:
                    r = c.patch(loc, headers={**base, "Upload-Offset": str(offset), "Content-Type": "application/offset+octet-stream"}, content=f.read(PART))
                    if r.status_code < 500 and r.status_code != 409:
                        self._check(r)
                        if r.status_code == 200:
                            asset = r.json()
                            break
                        offset = int(r.headers.get("upload-offset", offset + PART))
                        failures = 0
                        progress(min(1.0, offset / size))
                        if offset < size:
                            continue
                        raise AppError("buffer_error", "Buffer received the whole file but didn't confirm it.", 502, retryable=True)
                except httpx.TransportError:
                    pass
                failures += 1
                if failures > 4:
                    raise AppError("buffer_upload_interrupted", "The upload to Buffer kept getting interrupted. Try again, or download the clip and post it yourself.", 502, retryable=True)
                time.sleep(min(10, 2**failures) if self.env.environment != "test" else 0)
                try:  # ask how much arrived, then carry on from there
                    h = c.head(loc, headers=base)
                    if h.is_success:
                        offset = int(h.headers.get("upload-offset", offset))
                except httpx.TransportError:
                    pass
        if asset.get("status") != "ready" or not asset.get("id"):
            asset = self.wait_ready(asset.get("id"), org_id)
        progress(1.0)
        return asset

    def wait_ready(self, asset_id: str | None, org_id: str) -> dict:
        if not asset_id:
            raise AppError("buffer_error", "Buffer did not return an ID for the uploaded video.", 502, retryable=True)
        q = "query A($org: OrganizationId!, $ids: [AssetId!]!) { assets(input: { organizationId: $org, ids: $ids }) { edges { node { id status type } } } }"
        wait = 5
        for _ in range(8):
            time.sleep(wait if self.env.environment != "test" else 0)
            wait = min(60, wait * 2)
            edges = (self.gql(q, {"org": org_id, "ids": [asset_id]}).get("assets") or {}).get("edges") or []
            node = edges[0]["node"] if edges else {}
            if node.get("status") == "ready":
                return node
            if node.get("status") == "failed":
                raise AppError("buffer_media_rejected", "Buffer could not process this video. Download it and post it directly, or export it again.", 422)
        raise AppError("buffer_error", "Buffer is still processing the video after several minutes. Try again shortly.", 502, retryable=True)

    def create_post(self, *, channel: dict, text: str, title: str, asset_id: str, mode: str, due_at: str | None, scheduling_type: str, options: dict) -> dict:
        service = channel["service"]
        inp: dict = {"channelId": channel["id"], "text": text, "schedulingType": scheduling_type, "mode": mode, "assets": [{"video": {"id": asset_id}}]}
        if due_at:
            inp["dueAt"] = due_at
        meta = {}
        if service == "instagram":
            meta["instagram"] = {"type": "reel", "shouldShareToFeed": options.get("share_to_feed", True)}
        elif service == "facebook":
            meta["facebook"] = {"type": "reel"}
        elif service == "youtube":
            meta["youtube"] = {"title": title.replace("<", "").replace(">", "")[:100], "categoryId": options.get("category_id", "22"), "privacy": options.get("privacy", "public"), "madeForKids": bool(options.get("made_for_kids", False)), "type": "short"}
        if meta:
            inp["metadata"] = meta
        q = """mutation CreatePost($input: CreatePostInput!) {
          createPost(input: $input) {
            __typename
            ... on PostActionSuccess { post { id status dueAt } }
            ... on MutationError { message }
          }
        }"""
        res = self.gql(q, {"input": inp}, mutation=True).get("createPost") or {}
        post = res.get("post")
        if not post or not post.get("id"):
            raise AppError("buffer_post_rejected", f"Buffer did not accept the post: {res.get('message') or 'no reason given'}", 422)
        return post

    def post(self, post_id: str) -> dict | None:
        q = "query P($id: PostId!) { post(input: { id: $id }) { id status dueAt sentAt externalLink notificationStatus error { message } } }"
        return self.gql(q, {"id": post_id}).get("post")


def for_user(db: Session, user_id: str) -> tuple[Buffer, Credential]:
    cred = credential(db, user_id)
    if not cred:
        raise AppError("buffer_not_connected", "Connect your Buffer account in Settings first. You can still download the clip and post it yourself.", 409)
    return Buffer(access_token(db, cred)), cred


def list_channels(b: Buffer) -> list[dict]:
    orgs = b.account().get("organizations") or []
    return [{**c, "organizationName": o.get("name", "")} for o in orgs for c in b.channels(o["id"])]


def allowed_scheduling(channel: dict) -> list[str]:
    s, t = channel.get("service"), channel.get("type")
    if (s, t) in (("instagram", "profile"), ("facebook", "group")):
        return ["notification"]
    return ["automatic", "notification"] if s in ("instagram", "tiktok", "youtube") else ["automatic"]


ASSET_TTL = timedelta(days=6)  # Buffer deletes unattached assets after seven days


def asset_reusable(asset_id: str | None, uploaded_at) -> bool:
    return bool(asset_id and uploaded_at and uploaded_at > utcnow() - ASSET_TTL)


