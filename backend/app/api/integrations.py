"""AI provider keys, Buffer, and access for external assistants (MCP)."""

from datetime import datetime, timedelta
from typing import Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .. import queue, service, settings_store
from ..ai import providers
from ..config import get_settings
from ..db import utcnow
from ..errors import AppError, NotFound
from ..events import log_event
from ..integrations import buffer as buf
from ..models import ApiToken, Clip, Credential, Job, OAuthClient, OAuthGrant, OAuthState, SocialPost, User
from ..security import decrypt, encrypt, hash_token, mask, new_token
from ..worker import refresh_posts
from . import views
from .deps import DB, CurrentUser, limiter

router = APIRouter(prefix="/api", tags=["integrations"])
AiName = Literal["openai", "anthropic"]

# --- AI providers -----------------------------------------------------------------------------------------------


def provider_view(db: Session, user: User | None, name: str) -> dict:
    """user=None shows the platform-wide configuration."""
    own = providers.get_credential(db, user.id if user else None, name)
    s = settings_store.load(db)
    default = s.openai_model if name == "openai" else s.anthropic_model
    shared = bool(user) and bool(providers.get_credential(db, None, name) or getattr(get_settings(), f"{name}_api_key"))
    env = not user and bool(getattr(get_settings(), f"{name}_api_key"))
    source = "personal" if user and own else "platform" if shared or (not user and own) else "environment" if env else None
    shown = own or (providers.get_credential(db, None, name) if user else None)
    return {
        "name": name, "label": providers.NAMES[name], "configured": bool(source), "source": source, "masked": own.meta.get("masked") if own else None,
        "model": (own.meta.get("model") if own else None) or default, "default_model": default, "models": (shown.meta.get("models") or []) if shown else [],
        "status": shown.status if shown else ("untested" if source else None), "last_error": shown.last_error if shown else None, "last_checked_at": views.iso(shown.last_checked_at) if shown else None,
        "shared_available": shared,
    }  # fmt: skip


class KeyIn(BaseModel):
    key: str | None = Field(None, min_length=8, max_length=400)
    model: str | None = Field(None, max_length=100, pattern=r"^[\w.\-:]+$")

    @field_validator("key")
    @classmethod
    def _k(cls, v):
        if v and (any(c.isspace() for c in v.strip()) or not v.isascii()):
            raise ValueError("The key contains spaces or unusual characters. Copy it again.")
        return v.strip() if v else v


def save_key(db: Session, user: User | None, name: str, body: KeyIn) -> dict:
    """A new key is checked with the provider before it is stored."""
    owner = user.id if user else None
    cred = providers.get_credential(db, owner, name)
    key = body.key or (decrypt(cred.secret_enc)["key"] if cred else None)
    if not key:
        raise AppError("key_missing", "Enter an API key.", 422)
    models = providers.list_models(providers.Provider(name, key, body.model or "", "personal"))
    model = body.model or (cred.meta.get("model") if cred else None)
    if model and models and model not in models:
        raise AppError("ai_model_not_found", f"This key has no access to the model “{model}”. Choose one from the list.", 422, data={"models": models})
    if not cred:
        cred = Credential(user_id=owner, owner_key=owner or "platform", provider=name)
        db.add(cred)
    cred.secret_enc, cred.meta = encrypt({"key": key}), {"masked": mask(key), "model": model, "models": models[:80]}
    cred.status, cred.last_error, cred.last_checked_at = "ok", None, utcnow()
    db.commit()
    return provider_view(db, user, name)


def test_key(db: Session, user: User | None, name: str) -> dict:
    owner = user.id if user else None
    cred = providers.get_credential(db, owner, name)
    if cred:
        p = providers.Provider(name, decrypt(cred.secret_enc)["key"], "", "personal")
    elif user:
        p = providers.resolve(db, user, name)
    else:
        env = getattr(get_settings(), f"{name}_api_key")
        p = providers.Provider(name, env, "", "platform") if env else None
    if not p:
        raise AppError("provider_not_configured", "There is no key to test. Add one first.", 409)
    try:
        models = providers.list_models(p)
    except AppError as e:
        if cred:
            cred.status, cred.last_error, cred.last_checked_at = "error", e.message, utcnow()
            db.commit()
        return {"ok": False, "error": e.message, "provider": provider_view(db, user, name)}
    if cred:
        cred.status, cred.last_error, cred.last_checked_at = "ok", None, utcnow()
        cred.meta = {**cred.meta, "models": models[:80]}
        db.commit()
    return {"ok": True, "models": models, "provider": provider_view(db, user, name)}


@router.get("/providers")
def list_providers(db: DB, user: CurrentUser):
    return {"preference": user.ai_preference, "providers": [provider_view(db, user, n) for n in providers.AI_PROVIDERS]}


@router.put("/providers/{name}")
def put_provider(name: AiName, body: KeyIn, db: DB, user: CurrentUser):
    limiter.check(f"key:{user.id}", 20, 600)
    return save_key(db, user, name, body)


@router.post("/providers/{name}/test")
def test_provider(name: AiName, db: DB, user: CurrentUser):
    limiter.check(f"key:{user.id}", 20, 600)
    return test_key(db, user, name)


@router.delete("/providers/{name}", status_code=204)
def delete_provider(name: AiName, db: DB, user: CurrentUser):
    db.execute(delete(Credential).where(Credential.owner_key == user.id, Credential.provider == name))
    db.commit()


# --- Buffer -------------------------------------------------------------------------------------------------------


def buffer_view(db: Session, user: User) -> dict:
    c = buf.credential(db, user.id)
    base = {"connected": False, "oauth_available": buf.oauth_configured(db), "channels": [], "categories": buf.YOUTUBE_CATEGORIES}
    if not c:
        return base
    return {**base, "connected": c.status != "error", "kind": c.kind, "email": c.meta.get("email"), "masked": c.meta.get("masked"), "status": c.status, "last_error": c.last_error, "last_checked_at": views.iso(c.last_checked_at), "channels": c.meta.get("channels") or []}


def refresh_channels(db: Session, cred: Credential, api: buf.Buffer) -> None:
    acct = api.account()
    chans = [
        {
            "id": c["id"],
            "name": c.get("displayName") or c.get("name") or c["service"],
            "service": c["service"],
            "type": c.get("type"),
            "avatar": c.get("avatar"),
            "organization_id": c["organizationId"],
            "organization_name": c.get("organizationName"),
            "disconnected": bool(c.get("isDisconnected")),
            "locked": bool(c.get("isLocked")),
            "queue_paused": bool(c.get("isQueuePaused")),
            "scheduling": buf.allowed_scheduling(c),
            "supported": c["service"] in ("youtube", "instagram", "facebook", "tiktok"),
        }
        for o in acct.get("organizations") or []
        for c in ({**x, "organizationName": o.get("name")} for x in api.channels(o["id"]))
    ]
    cred.meta = {**cred.meta, "email": acct.get("email"), "channels": chans}
    cred.status, cred.last_error, cred.last_checked_at = "ok", None, utcnow()
    db.commit()


@router.get("/buffer")
def buffer_status(db: DB, user: CurrentUser):
    return buffer_view(db, user)


class BufferKey(BaseModel):
    key: str = Field(min_length=8, max_length=2000)


@router.put("/buffer")
def buffer_connect(body: BufferKey, db: DB, user: CurrentUser):
    limiter.check(f"buffer:{user.id}", 15, 600)
    key = body.key.strip()
    api = buf.Buffer(key)
    try:
        acct = api.account()
    except AppError as e:
        if e.code == "buffer_auth_failed":  # nothing is saved yet, so "reconnect" would be the wrong advice
            raise AppError(e.code, "Buffer rejected this key. Check that it was copied completely and hasn't been revoked.", e.status) from e
        raise
    if not acct.get("id"):
        raise AppError("buffer_auth_failed", "Buffer didn't return an account for this key.", 409)
    cred = buf.credential(db, user.id) or Credential(user_id=user.id, owner_key=user.id, provider="buffer")
    cred.kind, cred.secret_enc, cred.meta = "api_key", encrypt({"key": key}), {"masked": mask(key)}
    db.add(cred)
    refresh_channels(db, cred, api)
    return buffer_view(db, user)


@router.post("/buffer/refresh")
def buffer_refresh(db: DB, user: CurrentUser):
    limiter.check(f"buffer:{user.id}", 15, 600)
    try:
        api, cred = buf.for_user(db, user.id)
        refresh_channels(db, cred, api)
    except AppError as e:
        cred = buf.credential(db, user.id)
        if cred and e.code in ("buffer_auth_failed", "buffer_expired", "buffer_forbidden"):
            cred.status, cred.last_error, cred.last_checked_at = "error", e.message, utcnow()
            db.commit()
        raise
    return buffer_view(db, user)


@router.delete("/buffer", status_code=204)
def buffer_disconnect(db: DB, user: CurrentUser):
    db.execute(delete(Credential).where(Credential.owner_key == user.id, Credential.provider == "buffer"))
    db.commit()


@router.post("/buffer/oauth")
def buffer_oauth(db: DB, user: CurrentUser):
    if not buf.oauth_configured(db):
        raise AppError("buffer_oauth_unavailable", "Sign-in with Buffer isn't set up on this server. Use a Buffer API key instead.", 409)
    state, verifier = new_token(), buf.new_verifier()
    db.add(OAuthState(state_hash=hash_token(state), user_id=user.id, provider="buffer", verifier_enc=encrypt({"v": verifier}), expires_at=utcnow() + timedelta(minutes=10)))
    db.commit()
    return {"url": buf.authorize_url(settings_store.load(db).buffer_client_id, state, verifier)}


@router.get("/buffer/callback")
def buffer_callback(db: DB, user: CurrentUser, state: str = "", code: str = "", error: str = "", error_description: str = ""):
    from urllib.parse import quote

    def back(**q):
        return RedirectResponse(f"{get_settings().app_url}/settings?tab=buffer&" + "&".join(f"{k}={quote(v)}" for k, v in q.items()), 303)

    row = db.get(OAuthState, hash_token(state)) if state else None
    if not row or row.expires_at < utcnow() or row.user_id != user.id:
        return back(buffer_error="This sign-in attempt expired. Start again.")
    verifier = decrypt(row.verifier_enc)["v"]
    db.delete(row)
    db.commit()
    if error or not code:
        return back(buffer_error=(error_description or error or "Buffer didn't complete the sign-in.")[:200])
    try:
        tokens = buf.exchange_code(db, code, verifier)
        cred = buf.credential(db, user.id) or Credential(user_id=user.id, owner_key=user.id, provider="buffer")
        cred.kind, cred.secret_enc, cred.meta = "oauth", encrypt(tokens), {}
        db.add(cred)
        db.commit()
        refresh_channels(db, cred, buf.Buffer(tokens["token"]))
    except AppError as e:
        return back(buffer_error=e.message[:300])
    return back(buffer_connected="1")


# --- posts ----------------------------------------------------------------------------------------------------------

LIMITS = {"youtube": 5000, "instagram": 2200, "facebook": 5000, "tiktok": 2200}


class Target(BaseModel):
    channel_id: str = Field(max_length=64)
    text: str = Field("", max_length=5000)
    title: str = Field("", max_length=100)
    scheduling_type: Literal["automatic", "notification"] = "automatic"
    privacy: Literal["public", "unlisted", "private"] = "public"
    category_id: str = Field("22", pattern=r"^\d{1,3}$")
    made_for_kids: bool = False
    share_to_feed: bool = True


class NewPost(BaseModel):
    clip_id: str
    targets: list[Target] = Field(min_length=1, max_length=20)
    mode: Literal["addToQueue", "shareNext", "shareNow", "customScheduled"] = "addToQueue"
    due_at: datetime | None = None
    # Publishing at once can't be undone, so the caller has to say so explicitly.
    confirm_publish_now: bool = False
    allow_repeat: bool = False


def enqueue_publish(db: Session, post: SocialPost) -> Job:
    # One attempt: a second blind submit could publish twice.
    return queue.enqueue(db, "publish", user_id=post.user_id, clip_id=post.clip_id, payload={"post_id": post.id}, dedupe_key=f"publish:{post.id}", priority=4, max_attempts=1)[0]


@router.post("/posts", status_code=202)
def create_posts(body: NewPost, db: DB, user: CurrentUser):
    limiter.check(f"post:{user.id}", 60, 3600, "posts")
    clip = service.get_clip(db, user, body.clip_id)
    if not clip.output_key:
        raise AppError("clip_not_rendered", "Export this clip before sending it to Buffer.", 409)
    if service.is_stale(clip):
        raise AppError("clip_stale", "This clip has changed since it was exported. Export it again first, so the right version is sent.", 409)
    if body.mode == "shareNow" and not body.confirm_publish_now:
        raise AppError("confirm_needed", "Confirm that you want to publish right away.", 409)
    due = None
    if body.mode == "customScheduled":
        if not body.due_at or body.due_at.tzinfo is None:
            raise AppError("due_missing", "Choose a date and time.", 422)
        due = body.due_at
        if due < utcnow() + timedelta(minutes=2):
            raise AppError("due_past", "Choose a time at least a few minutes from now.", 422)
    cred = buf.credential(db, user.id)
    if not cred:
        raise AppError("buffer_not_connected", "Connect your Buffer account in Settings first. You can still download the clip and post it yourself.", 409)
    chans = {c["id"]: c for c in cred.meta.get("channels") or []}
    rows = []
    if len({t.channel_id for t in body.targets}) != len(body.targets):
        raise AppError("duplicate_target", "The same channel was selected twice.", 422)
    for t in body.targets:
        ch = chans.get(t.channel_id)
        if not ch:
            raise AppError("channel_unknown", "One of the selected channels is no longer in your Buffer account. Refresh the channel list.", 409)
        name, svc = ch["name"], ch["service"]
        if not ch["supported"]:
            raise AppError("channel_unsupported", f"{name} is a {svc} channel. Clips can be sent to YouTube, Instagram, Facebook and TikTok.", 422)
        if ch["disconnected"]:
            raise AppError("channel_disconnected", f"{name} has lost its connection to {svc.capitalize()}. Reconnect it in Buffer, then refresh.", 409)
        if ch["locked"]:
            raise AppError("channel_locked", f"{name} is locked in Buffer, usually because of a plan limit. Unlock it there first.", 409)
        text = t.text.strip()
        if len(text.encode("utf-16-le")) // 2 > LIMITS[svc]:
            raise AppError("text_too_long", f"The text for {name} is too long. {svc.capitalize()} allows {LIMITS[svc]} characters.", 422)
        title = t.title.strip() or clip.title[:100]
        if svc == "youtube" and any(c in text + title for c in "<>"):
            raise AppError("bad_characters", "YouTube doesn't allow < or > in titles and descriptions.", 422)
        if t.scheduling_type not in ch["scheduling"]:
            raise AppError("scheduling_unsupported", f"{name} is a personal profile, and Buffer can only send you a reminder to post there yourself. Choose “Notify me”.", 422) if ch["scheduling"] == ["notification"] else AppError("scheduling_unsupported", f"{name} doesn't support reminders. Choose automatic publishing.", 422)
        prior = db.scalars(select(SocialPost).where(SocialPost.clip_id == clip.id, SocialPost.channel_id == t.channel_id, SocialPost.status.in_(("pending", "uploading", "submitting", "confirmed", "unknown")), SocialPost.buffer_status.is_distinct_from("removed"))).all()
        if any(p.status in ("pending", "uploading", "submitting") for p in prior):
            raise AppError("already_sending", f"This clip is already being sent to {name}.", 409)
        if prior and not body.allow_repeat:
            raise AppError("already_sent", f"This clip was already sent to {name}. Send it again only if you want a second post.", 409)
        opts = {"rendered_hash": clip.rendered_hash}
        if svc == "youtube":
            opts |= {"privacy": t.privacy, "category_id": t.category_id, "made_for_kids": t.made_for_kids}
        if svc == "instagram":
            opts |= {"share_to_feed": t.share_to_feed}
        # The same exported file needs uploading to Buffer only once per organisation.
        old = db.scalars(select(SocialPost).where(SocialPost.clip_id == clip.id, SocialPost.organization_id == ch["organization_id"], SocialPost.buffer_asset_id.is_not(None)).order_by(SocialPost.asset_uploaded_at.desc()).limit(5)).all()
        same = next((o for o in old if o.options.get("rendered_hash") == clip.rendered_hash), None)
        rows.append(SocialPost(user_id=user.id, clip_id=clip.id, organization_id=ch["organization_id"], channel_id=ch["id"], channel_name=name, service=svc, text=text, title=title, mode=body.mode, due_at=due, scheduling_type=t.scheduling_type, options=opts, buffer_asset_id=same.buffer_asset_id if same else None, asset_uploaded_at=same.asset_uploaded_at if same else None))
    db.add_all(rows)
    db.commit()
    return [views.post(p, clip.title, enqueue_publish(db, p)) for p in rows]


@router.get("/posts")
def list_posts(db: DB, user: CurrentUser, clip_id: str = ""):
    q = select(SocialPost).where(SocialPost.user_id == user.id)
    if clip_id:
        q = q.where(SocialPost.clip_id == clip_id)
    rows = db.scalars(q.order_by(SocialPost.created_at.desc()).limit(100)).all()
    titles = dict(db.execute(select(Clip.id, Clip.title).where(Clip.id.in_([p.clip_id for p in rows if p.clip_id]))).all())
    live = {j.payload.get("post_id"): j for j in db.scalars(select(Job).where(Job.user_id == user.id, Job.type == "publish", Job.status.in_(queue.LIVE)))}
    return [views.post(p, titles.get(p.clip_id), live.get(p.id)) for p in rows]


@router.post("/posts/refresh")
def refresh(db: DB, user: CurrentUser):
    limiter.check(f"postref:{user.id}", 20, 600, "refreshes")
    refresh_posts(db, user.id)
    return list_posts(db, user)


def resend(db: Session, post: SocialPost | None) -> Job:
    if not post or not post.clip_id:
        raise AppError("not_found", "The clip for this post no longer exists.", 404)
    if post.status == "unknown":
        raise AppError("buffer_unconfirmed", "Buffer may already have this post. Check your Buffer queue; if it isn't there, send the clip again from its page.", 409)
    if post.status != "failed":
        raise AppError("not_failed", "This post isn't in a failed state.", 409)
    if post.due_at and post.due_at < utcnow() + timedelta(minutes=2):
        raise AppError("due_past", "The scheduled time has passed. Send the clip again with a new time.", 409)
    post.status, post.error_message = "pending", None
    db.commit()
    return enqueue_publish(db, post)


@router.post("/posts/{post_id}/retry", status_code=202)
def retry_post(post_id: str, db: DB, user: CurrentUser):
    p = db.get(SocialPost, post_id)
    if not p or p.user_id != user.id:
        raise NotFound("Post")
    j = resend(db, p)
    return views.post(p, None, j)


@router.delete("/posts/{post_id}", status_code=204)
def dismiss_post(post_id: str, db: DB, user: CurrentUser):
    """Removes the local record only. Confirmed posts are managed in Buffer."""
    p = db.get(SocialPost, post_id)
    if not p or p.user_id != user.id:
        raise NotFound("Post")
    if p.status not in ("failed", "unknown"):
        raise AppError("not_failed", "Only failed or unconfirmed entries can be removed here. Manage sent posts in Buffer.", 409)
    db.delete(p)
    db.commit()


# --- external assistants (MCP) -----------------------------------------------------------------------------------------

SCOPES = {"clips:read": "See your videos, transcripts, clips and job status", "clips:write": "Analyse videos, create and export clips, and write captions"}


@router.get("/mcp")
def mcp_overview(db: DB, user: CurrentUser):
    tokens = db.scalars(select(ApiToken).where(ApiToken.user_id == user.id).order_by(ApiToken.created_at.desc()))
    grants = db.scalars(select(OAuthGrant).where(OAuthGrant.user_id == user.id, OAuthGrant.status == "active", OAuthGrant.expires_at > utcnow()).order_by(OAuthGrant.created_at.desc())).all()
    clients = {c.client_id: c.data for c in db.scalars(select(OAuthClient).where(OAuthClient.client_id.in_([g.client_id for g in grants])))}
    url = f"{get_settings().mcp_url}/mcp"
    return {
        "url": url, "public_https": url.startswith("https://"), "scopes": SCOPES,
        "tokens": [{"id": t.id, "name": t.name, "prefix": t.prefix, "scopes": t.scopes, "created_at": views.iso(t.created_at), "last_used_at": views.iso(t.last_used_at), "expires_at": views.iso(t.expires_at)} for t in tokens],
        "grants": [{"id": g.id, "client": clients.get(g.client_id, {}).get("client_name") or "Unnamed app", "scopes": g.scopes, "created_at": views.iso(g.created_at), "last_used_at": views.iso(g.last_used_at)} for g in grants],
    }  # fmt: skip


class NewToken(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    write: bool = True
    days: int | None = Field(90, ge=1, le=365)


@router.post("/mcp/tokens", status_code=201)
def create_token(body: NewToken, db: DB, user: CurrentUser):
    limiter.check(f"token:{user.id}", 20, 3600)
    raw = new_token("vcm_")
    t = ApiToken(user_id=user.id, name=body.name.strip(), prefix=raw[:10], token_hash=hash_token(raw), scopes=["clips:read", "clips:write"] if body.write else ["clips:read"], expires_at=utcnow() + timedelta(days=body.days) if body.days else None)
    db.add(t)
    db.commit()
    return {"id": t.id, "token": raw}


@router.delete("/mcp/tokens/{tid}", status_code=204)
def delete_token(tid: str, db: DB, user: CurrentUser):
    if not db.execute(delete(ApiToken).where(ApiToken.id == tid, ApiToken.user_id == user.id)).rowcount:
        raise NotFound("Token")
    db.commit()


@router.delete("/mcp/grants/{gid}", status_code=204)
def revoke_grant(gid: str, db: DB, user: CurrentUser):
    if not db.execute(delete(OAuthGrant).where(OAuthGrant.id == gid, OAuthGrant.user_id == user.id)).rowcount:
        raise NotFound("Connection")
    db.commit()


def _pending(db: Session, gid: str) -> tuple[OAuthGrant, OAuthClient]:
    g = db.get(OAuthGrant, gid)
    if not g or g.status != "pending" or g.expires_at < utcnow():
        raise AppError("consent_expired", "This connection request has expired. Start again from the app you were connecting.", 410)
    return g, db.get(OAuthClient, g.client_id)


@router.get("/oauth/consent/{gid}")
def consent(gid: str, db: DB, user: CurrentUser):
    g, c = _pending(db, gid)
    return {"client": c.data.get("client_name") or "Unnamed app", "redirect_host": urlparse(g.params["redirect_uri"]).netloc, "scopes": [{"id": s, "label": SCOPES[s]} for s in g.scopes], "email": user.email}


class Decision(BaseModel):
    approve: bool


@router.post("/oauth/consent/{gid}")
def decide(gid: str, body: Decision, request: Request, db: DB, user: CurrentUser):
    from mcp.server.auth.provider import construct_redirect_uri

    g, c = _pending(db, gid)
    p = g.params
    if not body.approve:
        db.delete(g)
        db.commit()
        return {"redirect": construct_redirect_uri(p["redirect_uri"], error="access_denied", state=p.get("state"), iss=get_settings().mcp_url)}
    code = new_token()
    g.user_id, g.status, g.code_hash, g.expires_at = user.id, "code", hash_token(code), utcnow() + timedelta(minutes=5)
    db.commit()
    log_event("audit", "mcp", "grant", f"Connected {c.data.get('client_name') or 'an app'} through OAuth.", user_id=user.id)
    return {"redirect": construct_redirect_uri(p["redirect_uri"], code=code, state=p.get("state"), iss=get_settings().mcp_url)}
