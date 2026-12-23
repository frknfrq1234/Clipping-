import json

import factories as f
import httpx
import pytest
import respx
from conftest import err
from sqlalchemy import select

from app.ai import heuristics, moments, providers, social
from app.errors import AppError
from app.models import Credential, UsageEvent

OAI, ANT = "https://api.openai.com/v1", "https://api.anthropic.com/v1"
OPENAI = providers.Provider("openai", "sk-x", "gpt-6-luna", "personal")
CLAUDE = providers.Provider("anthropic", "sk-y", "claude-sonnet-5-6", "personal")


def oai(payload, **kw):
    return httpx.Response(200, json={"status": "completed", "usage": {"input_tokens": 11, "output_tokens": 7}, "output": [{"type": "reasoning"}, {"type": "message", "content": [{"type": "output_text", "text": payload if isinstance(payload, str) else json.dumps(payload)}]}], **kw})


def ant(payload, stop="end_turn"):
    return httpx.Response(200, json={"stop_reason": stop, "usage": {"input_tokens": 5, "output_tokens": 3}, "content": [{"type": "text", "text": json.dumps(payload)}]})


def moment(a, b, score=80, **kw):
    return {"first_segment": a, "last_segment": b, "score": score, "category": "story", "title": "Father's advice", "hook": "He said this", "reason": "Emotional", **kw}


COPY = {"title": "T", "description": "D", "hashtags": ["#Money", "money", "life hack"], "hook": "H", "youtube": "a <b>", "instagram": "i", "facebook": "f", "tiktok": "t"}


@pytest.fixture(autouse=True)
def _fast(monkeypatch):
    monkeypatch.setattr(providers.time, "sleep", lambda s: None)


@respx.mock
def test_key_is_checked_encrypted_and_never_returned(client, db):
    respx.get(f"{OAI}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "gpt-6-luna"}, {"id": "whisper-1"}, {"id": "gpt-6-sol"}]}))
    r = client.put("/api/providers/openai", json={"key": "sk-super-secret-1234"})
    assert r.json()["status"] == "ok" and r.json()["models"] == ["gpt-6-sol", "gpt-6-luna"]
    assert "super-secret" not in client.get("/api/providers").text + r.text
    assert "super-secret" not in db.scalar(select(Credential.secret_enc))
    assert err(client.put("/api/providers/openai", json={"model": "gpt-none"})) == "ai_model_not_found"


@respx.mock
def test_bad_key_is_not_saved(client, db):
    respx.get(f"{ANT}/models").mock(return_value=httpx.Response(401, json={"error": {"type": "authentication_error", "message": "invalid x-api-key"}}))
    r = client.put("/api/providers/anthropic", json={"key": "sk-ant-wrong-key"})
    assert err(r) == "ai_auth_failed" and "Claude rejected the API key" in r.json()["error"]["message"]
    assert not db.scalars(select(Credential)).all()


@respx.mock
@pytest.mark.parametrize(
    ("resp", "code"),
    [
        (httpx.Response(429, json={"error": {"code": "insufficient_quota", "message": "quota"}}), "ai_no_credit"), (httpx.Response(429, json={"error": {"message": "slow"}}), "ai_rate_limited"),
        (httpx.Response(404, json={"error": {"message": "no model"}}), "ai_model_not_found"), (httpx.Response(503, text="oops"), "ai_unavailable"), (httpx.Response(400, json={"error": {"message": "bad"}}), "ai_request_failed"),
        (oai("not json"), "ai_bad_output"), (oai("{}", status="incomplete"), "ai_truncated"),
    ],
)  # fmt: skip
def test_provider_errors_are_specific(resp, code):
    respx.post(f"{OAI}/responses").mock(return_value=resp)
    with pytest.raises(AppError) as e:
        social.with_ai(OPENAI, "text", "t", "")
    assert e.value.code == code


@respx.mock
def test_retries_after_a_dropped_connection():
    route = respx.post(f"{OAI}/responses").mock(side_effect=[httpx.ConnectError("x"), httpx.Response(500), oai(COPY)])
    out = social.with_ai(OPENAI, "text", "t", "")
    assert route.call_count == 3 and out["source"] == "openai" and out["hashtags"] == ["Money", "lifehack"] and "<" not in out["youtube"]
    body = json.loads(route.calls[0].request.content)
    assert body["text"]["format"]["strict"] and body["store"] is False and body["text"]["format"]["schema"]["additionalProperties"] is False


@respx.mock
def test_claude_request_and_refusal():
    route = respx.post(f"{ANT}/messages").mock(side_effect=[ant(COPY), ant({}, "refusal")])
    assert social.with_ai(CLAUDE, "text", "t", "")["source"] == "anthropic"
    req = route.calls[0].request
    assert req.headers["x-api-key"] == "sk-y" and json.loads(req.content)["output_config"]["format"]["type"] == "json_schema"
    with pytest.raises(AppError, match="declined"):
        social.with_ai(CLAUDE, "text", "t", "")


def _inputs():
    from app.speech.transcribe import to_segments

    ws = f.words()
    return to_segments(ws), ws, {"audio": [0.1] * 200, "motion": [0.01] * 60}


@respx.mock
def test_moments_from_both_providers_do_not_overlap():
    segs, ws, sig = _inputs()
    n = len(segs)
    respx.post(f"{OAI}/responses").mock(return_value=oai({"moments": [moment(1, 3, 82), moment(1, 3, 90), moment(999, 1000), moment(3, 1)]}))
    respx.post(f"{ANT}/messages").mock(return_value=ant({"moments": [moment(1, 3, 88), moment(n - 3, n - 1, 71)]}))
    out, label, note = moments.detect([OPENAI, CLAUDE], segs, ws, sig, 60, target=15, want=5)
    assert label == "openai+anthropic" and note is None and out
    spans = sorted((m["start"], m["end"]) for m in out)
    assert all(a[1] <= b[0] + 0.01 for a, b in zip(spans, spans[1:]))
    assert all(0 <= m["start"] < m["end"] <= 60 for m in out)


@respx.mock
def test_failed_provider_falls_back_and_says_so():
    segs, ws, sig = _inputs()
    respx.post(f"{OAI}/responses").mock(return_value=httpx.Response(401, json={"error": {"message": "bad"}}))
    out, label, note = moments.detect([OPENAI], segs, ws, sig, 60, target=15, want=3)
    assert label == "builtin" and "rejected the API key" in note and out and all(m["provider"] == "builtin" for m in out)


def test_builtin_analyser_quotes_only_what_was_said():
    segs, ws, sig = _inputs()
    out, _, _ = moments.detect([], segs, ws, sig, 60, target=15, want=3)
    said = " ".join(w["w"] for w in ws).lower()
    assert out and out == sorted(out, key=lambda m: -m["score"])
    for m in out:
        assert m["reason"] and m["title"].rstrip("….?!").lower()[:20] in said
    copy = social.builtin("My father called me. Why save money?", "My father called me")
    assert copy["source"] == "builtin" and all(t.lower() in "my father called me why save money shorts" for t in copy["hashtags"])
    assert "why" not in heuristics.keywords("Why would you? Money money")


def test_no_transcript_uses_activity():
    out, label, _ = moments.detect([], [], [], {"audio": [0.01] * 400 + [0.5] * 100 + [0.01] * 700, "motion": [0.01] * 120}, 120, target=15, want=2)
    assert label == "builtin" and "No speech" in out[0]["reason"]
    silent, _, _ = moments.detect([], [], [], {"audio": [], "motion": [0.1] * 60}, 60, target=15, want=2)
    assert "loudness" not in silent[0]["reason"]


@respx.mock
def test_assistant(client, db):
    p = f.project(db)
    f.exported_clip(db, p)
    assert err(client.post(f"/api/projects/{p.id}/chat", json={"message": "hi"})) == "provider_not_configured"
    respx.get(f"{ANT}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "claude-sonnet-5-6"}]}))
    client.put("/api/providers/anthropic", json={"key": "sk-ant-good-key-1"})
    reply = {"reply": "Try these.", "clip_ideas": [{"first_segment": 1, "last_segment": 3, "title": "Idea", "reason": "R"}, {"first_segment": 77, "last_segment": 99, "title": "Bogus", "reason": ""}], "copy_edits": [{"clip_number": 1, "field": "title", "value": "Better"}, {"clip_number": 9, "field": "title", "value": "x"}, {"clip_number": 1, "field": "words", "value": "x"}]}
    route = respx.post(f"{ANT}/messages").mock(return_value=ant(reply))
    msgs = client.post(f"/api/projects/{p.id}/chat", json={"message": "find moments"}).json()
    assert len(msgs[1]["clip_ideas"]) == 1 and len(msgs[1]["copy_edits"]) == 1 and msgs[1]["provider"] == "anthropic"
    assert "father called me" in route.calls[0].request.content.decode()
    assert client.get(f"/api/clips/{msgs[1]['copy_edits'][0]['clip_id']}").json()["title"] == "A clip"  # proposals don't apply themselves
    client.post(f"/api/projects/{p.id}/chat", json={"message": "more"})
    assert len(client.get(f"/api/projects/{p.id}/chat").json()["messages"]) == 4
    assert db.scalar(select(UsageEvent.input_tokens)) == 5
    assert client.delete(f"/api/projects/{p.id}/chat").status_code == 204


@respx.mock
def test_social_copy_endpoint(client, db):
    c = f.exported_clip(db, f.project(db))
    assert client.post(f"/api/clips/{c.id}/social", json={}).json()["social"]["source"] == "builtin"
    assert err(client.post(f"/api/clips/{c.id}/social", json={"provider": "openai"})) == "provider_not_configured"
    respx.get(f"{OAI}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "gpt-6-luna"}]}))
    client.put("/api/providers/openai", json={"key": "sk-good-key-123"})
    respx.post(f"{OAI}/responses").mock(return_value=oai(COPY))
    r = client.post(f"/api/clips/{c.id}/social", json={"instructions": "funny"}).json()
    assert r["social"]["source"] == "openai" and r["stale"] is False  # copy isn't burned into the video


@respx.mock
def test_platform_key_is_shared_and_personal_key_wins(admin, client):
    respx.get(f"{OAI}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "gpt-6-luna"}]}))
    admin.put("/api/admin/providers/openai", json={"key": "sk-platform-key-1"})
    v = client.get("/api/providers").json()["providers"][0]
    assert v["configured"] and v["source"] == "platform" and v["masked"] is None
    client.put("/api/providers/openai", json={"key": "sk-personal-key-1"})
    assert client.get("/api/providers").json()["providers"][0]["source"] == "personal"
    client.delete("/api/providers/openai")
    assert client.get("/api/providers").json()["providers"][0]["source"] == "platform"


def test_builtin_reasons_describe_the_real_opening():
    late = [{"s": 0, "e": 9, "text": "We spent the morning walking around the old market looking at prices and then nobody talks about the rent"}, {"s": 9, "e": 14, "text": "It was quiet."}]
    _, _, why = heuristics.score_window(late, [], [], (-30.0, 2.0))
    assert "opens with a hook" not in why.lower() and "further in" in why
    _, _, why = heuristics.score_window([{"s": 0, "e": 4, "text": "Nobody talks about the rent."}, late[1]], [], [], (-30.0, 2.0))
    assert "opens with a hook" in why.lower()


def test_builtin_title_comes_from_the_first_half():
    segs = [{"s": 0, "e": 10, "text": "Rent went up by 40% in one year."}, {"s": 10, "e": 20, "text": "We had to move twice."}, {"s": 20, "e": 40, "text": "Let me tell you the secret my father told me the night he died."}]
    assert heuristics.title_from(segs) == "Rent went up by 40% in one year"


def test_builtin_captions_do_not_repeat_a_line():
    c = social.builtin("What is the biggest mistake people make with money? They wait.", "What is the biggest mistake people make with money?")
    for p in ("instagram", "facebook"):
        assert c[p].count("biggest mistake people") == 1
