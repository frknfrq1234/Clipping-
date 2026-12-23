"""Clients for the official OpenAI (Responses) and Anthropic (Messages) HTTP APIs."""

import json
import logging
import time
from dataclasses import dataclass, field
from typing import TypeVar

import httpx
from pydantic import BaseModel, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import settings_store
from ..config import get_settings
from ..errors import AppError
from ..models import Credential, UsageEvent, User
from ..security import decrypt

log = logging.getLogger("viralclip.ai")
T = TypeVar("T", bound=BaseModel)
NAMES = {"openai": "OpenAI", "anthropic": "Claude", "builtin": "Built-in analyser"}
AI_PROVIDERS = ("openai", "anthropic")
MAX_OUTPUT = 12000


@dataclass
class Provider:
    name: str
    key: str
    model: str
    scope: str  # "personal" or "platform"
    usage: list[tuple[int, int]] = field(default_factory=list)

    @property
    def label(self) -> str:
        return NAMES[self.name]


# --- choosing a provider -------------------------------------------------------------------------


def get_credential(db: Session, user_id: str | None, provider: str) -> Credential | None:
    return db.scalar(select(Credential).where(Credential.owner_key == (user_id or "platform"), Credential.provider == provider))


def resolve(db: Session, user: User, name: str) -> Provider | None:
    """The user's own key first, then the platform key from the admin panel, then the environment."""
    s = settings_store.load(db)
    default_model = s.openai_model if name == "openai" else s.anthropic_model
    for scope, owner in (("personal", user.id), ("platform", None)):
        if c := get_credential(db, owner, name):
            return Provider(name, decrypt(c.secret_enc)["key"], c.meta.get("model") or default_model, scope)
    if key := getattr(get_settings(), f"{name}_api_key"):
        return Provider(name, key, default_model, "platform")
    return None


def choose(db: Session, user: User, preference: str | None = None) -> list[Provider]:
    """Providers to use, in order. An empty list means none is configured (or 'builtin' was chosen)."""
    pref = preference or user.ai_preference or "auto"
    if pref == "builtin":
        return []
    configured = [p for n in AI_PROVIDERS if (p := resolve(db, user, n))]
    if pref == "both":
        return configured
    if pref in AI_PROVIDERS:
        match = [p for p in configured if p.name == pref]
        if not match:
            raise AppError("provider_not_configured", f"{NAMES[pref]} is selected as your AI provider, but it has no API key. Add one in Settings, or pick a different provider.", 409)
        return match
    return configured[:1]


# --- calls -----------------------------------------------------------------------------------------


def raise_for_openai(r: httpx.Response) -> None:
    if r.is_success:
        return
    _raise(r, "OpenAI")


def _raise(r: httpx.Response, who: str) -> None:
    try:
        err = r.json().get("error") or {}
        detail, kind = str(err.get("message") or ""), str(err.get("code") or err.get("type") or "")
    except (ValueError, AttributeError):
        detail, kind = "", ""
    if r.status_code == 401:
        raise AppError("ai_auth_failed", f"{who} rejected the API key. Check that it was copied completely and hasn't been revoked.", 409)
    if r.status_code == 403:
        raise AppError("ai_forbidden", f"This {who} key isn't allowed to do that: {detail[:200] or 'permission denied'}", 409)
    if kind == "insufficient_quota" or "credit balance" in detail:
        raise AppError("ai_no_credit", f"This {who} account has no credit left. Add billing credit with {who}, then retry.", 409)
    if r.status_code == 404:
        raise AppError("ai_model_not_found", f"{who} doesn't recognise the selected model for this key. Choose another model in Settings.", 409)
    if r.status_code == 429:
        raise AppError("ai_rate_limited", f"{who} is rate-limiting requests. Wait a minute and try again.", 429, retryable=True, retry_after=_retry_after(r, 60))
    if r.status_code in (500, 502, 503, 504, 529):
        raise AppError("ai_unavailable", f"{who} is temporarily unavailable (HTTP {r.status_code}). Try again shortly.", 503, retryable=True)
    raise AppError("ai_request_failed", f"{who} refused the request (HTTP {r.status_code}): {detail[:300]}", 502)


def _retry_after(r: httpx.Response, default: int) -> int:
    try:
        return max(1, int(float(r.headers.get("retry-after", default))))
    except ValueError:
        return default


def _post(url: str, headers: dict, body: dict, who: str) -> dict:
    for attempt in range(3):
        try:
            r = httpx.post(url, headers=headers, json=body, timeout=httpx.Timeout(240, connect=15))
        except httpx.TransportError as e:
            if attempt == 2:
                raise AppError("ai_network_error", f"Could not reach {who}. Check the server's internet connection and try again.", 502, retryable=True) from e
            time.sleep(1 + attempt * 2)
            continue
        if r.status_code in (429, 500, 502, 503, 529) and attempt < 2 and "insufficient_quota" not in r.text:
            wait = _retry_after(r, 2 + attempt * 4)
            if wait <= 20:
                time.sleep(wait)
                continue
        break
    if not r.is_success:
        _raise(r, who)
    return r.json()


def _headers(p: Provider) -> dict:
    if p.name == "openai":
        return {"Authorization": f"Bearer {p.key}"}
    return {"x-api-key": p.key, "anthropic-version": "2023-06-01"}


def _call(p: Provider, system: str, messages: list[dict], schema: dict, name: str) -> str:
    env = get_settings()
    if p.name == "openai":
        body = {
            "model": p.model, "instructions": system, "input": messages, "max_output_tokens": MAX_OUTPUT, "store": False,
            "text": {"format": {"type": "json_schema", "name": name, "strict": True, "schema": schema}},
        }  # fmt: skip
        data = _post(f"{env.openai_base_url}/responses", _headers(p), body, "OpenAI")
        u = data.get("usage") or {}
        p.usage.append((u.get("input_tokens", 0), u.get("output_tokens", 0)))
        parts = [c for o in data.get("output", []) if o.get("type") == "message" for c in o.get("content", [])]
        if any(c.get("type") == "refusal" for c in parts):
            raise AppError("ai_refused", "OpenAI declined to analyse this content.", 422)
        if data.get("status") == "incomplete":
            raise AppError("ai_truncated", "OpenAI's answer was cut off before it finished. Try again with fewer clips.", 502, retryable=True)
        return "".join(c.get("text", "") for c in parts if c.get("type") == "output_text")
    body = {"model": p.model, "max_tokens": MAX_OUTPUT, "system": system, "messages": messages, "output_config": {"format": {"type": "json_schema", "schema": schema}}}
    data = _post(f"{env.anthropic_base_url}/messages", _headers(p), body, "Claude")
    u = data.get("usage") or {}
    p.usage.append((u.get("input_tokens", 0), u.get("output_tokens", 0)))
    stop = data.get("stop_reason")
    if stop == "refusal":
        raise AppError("ai_refused", "Claude declined to analyse this content.", 422)
    if stop == "max_tokens":
        raise AppError("ai_truncated", "Claude's answer was cut off before it finished. Try again with fewer clips.", 502, retryable=True)
    return "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")


def _strict_schema(model: type[BaseModel]) -> dict:
    """JSON Schema in the subset both providers accept: closed objects, everything required, no bounds."""
    drop = {"title", "default", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "pattern"}

    def fix(node, in_props=False):
        if isinstance(node, dict):
            out = {k: fix(v, k in ("properties", "$defs")) for k, v in node.items() if in_props or k not in drop}
            if not in_props and out.get("type") == "object":
                out["additionalProperties"] = False
                out["required"] = list(out.get("properties", {}))
            return out
        return [fix(v) for v in node] if isinstance(node, list) else node

    return fix(model.model_json_schema())


def generate(p: Provider, system: str, messages: list[dict], model: type[T]) -> T:
    """Structured generation. The answer is always validated here: schema adherence is not guaranteed upstream."""
    schema = _strict_schema(model)
    for attempt in range(2):
        text = _call(p, system, messages, schema, model.__name__.lower())
        try:
            return model.model_validate(json.loads(text[text.index("{") : text.rindex("}") + 1]))
        except (ValueError, ValidationError) as e:
            log.warning("%s returned invalid structured output (attempt %d): %s", p.name, attempt + 1, str(e)[:300])
    raise AppError("ai_bad_output", f"{p.label} returned an answer in an unexpected format twice. Try again, or switch provider.", 502, retryable=True)


def record_usage(db: Session, user_id: str, p: Provider) -> None:
    for i, o in p.usage:
        db.add(UsageEvent(user_id=user_id, kind="ai", provider=p.name, model=p.model, input_tokens=i, output_tokens=o))
    p.usage.clear()


def list_models(p: Provider) -> list[str]:
    """Doubles as the connection test: listing models checks the key without spending tokens."""
    env = get_settings()
    base = env.openai_base_url if p.name == "openai" else env.anthropic_base_url
    try:
        r = httpx.get(f"{base}/models", headers=_headers(p), params={"limit": 1000} if p.name == "anthropic" else None, timeout=20)
    except httpx.TransportError as e:
        raise AppError("ai_network_error", f"Could not reach {p.label}. Check the server's internet connection.", 502, retryable=True) from e
    if not r.is_success:
        _raise(r, p.label)
    ids = [m["id"] for m in r.json().get("data", [])]
    if p.name == "openai":
        skip = ("audio", "realtime", "transcribe", "tts", "image", "embedding", "whisper", "moderation", "search", "live", "translate", "sora", "dall-e", "instruct", "davinci", "babbage")
        ids = [i for i in ids if i.startswith(("gpt-", "o1", "o3", "o4", "chatgpt")) and not any(x in i for x in skip)]
    return sorted(ids, reverse=True)
