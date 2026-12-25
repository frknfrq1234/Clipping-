import json

import httpx
import respx
from sqlalchemy import select

from app.ai import video
from app.models import UsageEvent

OAI = "https://api.openai.com/v1"
REQUEST = {
    "topic": "Helping local restaurants get more online orders",
    "audience": "Local restaurant owners",
    "objective": "leads",
    "duration": 30,
    "tone": "bold",
    "voice": "female",
    "platform": "instagram",
    "notes": "",
    "provider": "auto",
}


def test_builtin_plan_is_editable_and_labelled(client):
    response = client.post("/api/video/plan", json=REQUEST)
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["source"] == "builtin"
    assert plan["language"] == "en-US"
    assert plan["voice"] == "female"
    assert plan["duration"] == 30
    assert plan["scenes"][0]["start"] == 0
    assert plan["scenes"][-1]["end"] == 30
    assert len(plan["scenes"]) == 5
    assert "No view count is guaranteed" in plan["script"]


def test_long_business_input_is_normalized(client):
    response = client.post("/api/video/plan", json={**REQUEST, "topic": "x" * 300, "audience": "y" * 200, "provider": "builtin"})
    assert response.status_code == 200, response.text
    assert all(len(scene["narration"]) <= 500 for scene in response.json()["scenes"])


def test_explicit_ai_provider_needs_a_key(client):
    response = client.post("/api/video/plan", json={**REQUEST, "provider": "openai"})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "provider_not_configured"


@respx.mock
def test_ai_plan_uses_structured_output_and_records_usage(client, db):
    respx.get(f"{OAI}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "gpt-6-luna"}]}))
    assert client.put("/api/providers/openai", json={"key": "sk-good-key-123"}).status_code == 200
    request = video.VideoRequest.model_validate(REQUEST)
    payload = video.builtin(request).model_dump()
    payload["title"] = "AI-written restaurant plan"
    respx.post(f"{OAI}/responses").mock(
        return_value=httpx.Response(
            200,
            json={
                "status": "completed",
                "usage": {"input_tokens": 11, "output_tokens": 7},
                "output": [{"type": "message", "content": [{"type": "output_text", "text": json.dumps(payload)}]}],
            },
        )
    )
    response = client.post("/api/video/plan", json={**REQUEST, "provider": "openai"})
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["source"] == "openai"
    assert plan["source_label"] == "OpenAI"
    assert plan["title"] == "AI-written restaurant plan"
    assert plan["language"] == "en-US"
    assert db.scalar(select(UsageEvent.input_tokens)) == 11
    assert db.scalar(select(UsageEvent.output_tokens)) == 7


@respx.mock
def test_auto_mode_labels_a_builtin_fallback_after_provider_error(client):
    respx.get(f"{OAI}/models").mock(return_value=httpx.Response(200, json={"data": [{"id": "gpt-6-luna"}]}))
    assert client.put("/api/providers/openai", json={"key": "sk-bad-key-123"}).status_code == 200
    respx.post(f"{OAI}/responses").mock(return_value=httpx.Response(401, json={"error": {"message": "invalid key"}}))
    response = client.post("/api/video/plan", json={**REQUEST, "provider": "auto"})
    assert response.status_code == 200, response.text
    assert response.json()["source"] == "builtin"
    assert "Built-in draft shown instead" in response.json()["note"]
