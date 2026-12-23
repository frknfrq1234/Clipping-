import base64
import hashlib
import secrets

import factories as f
import pytest
from conftest import err
from sqlalchemy import select

from app.models import Clip, Job

TOOLS = {"analyse_video", "find_viral_moments", "create_clip", "list_generated_clips", "get_processing_status", "generate_social_caption", "export_clip", "list_videos"}


def rpc(server, token, method, params=None):
    h = {"accept": "application/json, text/event-stream", **({"authorization": f"Bearer {token}"} if token else {})}
    return server.post("/mcp", headers=h, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})


def call(server, token, name, **args):
    r = rpc(server, token, "tools/call", {"name": name, "arguments": args}).json()["result"]
    return r.get("structuredContent"), r.get("isError", False), r["content"][0]["text"] if r["content"] else ""


@pytest.fixture
def token(client):
    return client.post("/api/mcp/tokens", json={"name": "t"}).json()["token"]


def test_requires_a_token_and_points_to_oauth(server, client):
    r = rpc(server, None, "tools/list")
    assert r.status_code == 401 and "resource_metadata=" in r.headers["www-authenticate"]
    assert rpc(server, "vcm_wrong", "tools/list").status_code == 401
    meta = server.get("/.well-known/oauth-protected-resource/mcp").json()
    assert meta["resource"] == "https://testserver/mcp"
    assert server.get("/.well-known/oauth-authorization-server").json()["code_challenge_methods_supported"] == ["S256"]


def test_tools_listed_and_none_can_publish(server, token):
    tools = {t["name"]: t for t in rpc(server, token, "tools/list").json()["result"]["tools"]}
    assert set(tools) == TOOLS
    assert not [t for t in tools if any(w in t for w in ("publish", "post", "schedule", "buffer"))]
    assert all(t["description"] for t in tools.values())
    assert tools["list_videos"]["annotations"]["readOnlyHint"] is True and tools["create_clip"]["annotations"]["readOnlyHint"] is False


def test_tool_flow(server, client, token, db):
    p = f.project(db)
    vids, bad, _ = call(server, token, "list_videos")
    assert not bad and vids["videos"][0]["video_id"] == p.id
    out, _, _ = call(server, token, "find_viral_moments", video_id=p.id, include_transcript=True)
    assert "father" in str(out["transcript"])
    made, bad, _ = call(server, token, "create_clip", video_id=p.id, start_seconds=5, end_seconds=20, title="From chat", hook_text="Listen")
    assert not bad and made["status"] == "rendering" and made["job"]["status"] == "queued"
    _, bad, msg = call(server, token, "create_clip", video_id=p.id, start_seconds=50, end_seconds=500)
    assert bad and "inside the video" in msg
    status, _, _ = call(server, token, "get_processing_status")
    assert len(status["active_jobs"]) == 1
    pending, _, _ = call(server, token, "export_clip", clip_id=made["clip_id"])
    assert pending["ready"] is False and "download_url" not in pending
    c = f.exported_clip(db, p, 25, 40)
    done, _, _ = call(server, token, "export_clip", clip_id=c.id)
    assert done["ready"], done
    assert server.get(done["download_url"]).content == b"0123456789" * 100
    assert err(server.get(done["download_url"][:-3] + "abc")) == "link_expired"
    cap, _, _ = call(server, token, "generate_social_caption", clip_id=c.id, platform="tiktok")
    assert list(cap["captions"]) == ["tiktok"] and cap["written_by"] == "Built-in analyser"
    a, _, _ = call(server, token, "analyse_video", video_id=p.id)
    assert a["started"] and db.scalar(select(Job).where(Job.type == "process"))


def test_isolation_between_users(server, client, other, db):
    p = f.project(db)
    c = f.exported_clip(db, p)
    t = other.post("/api/mcp/tokens", json={"name": "t"}).json()["token"]
    assert call(server, t, "list_videos")[0]["videos"] == []
    assert call(server, t, "find_viral_moments", video_id=p.id)[1]
    assert call(server, t, "export_clip", clip_id=c.id)[1]


def test_read_only_token(server, client, db):
    p = f.project(db)
    t = client.post("/api/mcp/tokens", json={"name": "t", "write": False}).json()["token"]
    assert not call(server, t, "list_videos")[1]
    _, bad, msg = call(server, t, "create_clip", video_id=p.id, start_seconds=0, end_seconds=10)
    assert bad and "read-only" in msg and not db.scalars(select(Clip)).all()


def test_revoked_token_stops_working(server, client, token):
    tid = client.get("/api/mcp").json()["tokens"][0]["id"]
    client.delete(f"/api/mcp/tokens/{tid}")
    assert rpc(server, token, "tools/list").status_code == 401


def test_oauth_end_to_end(server, client, db):
    f.project(db)
    cb = "https://chatgpt.com/connector/oauth/abc"
    reg = server.post("/register", json={"client_name": "ChatGPT", "redirect_uris": [cb], "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]})
    assert reg.status_code == 201, reg.text
    cid = reg.json()["client_id"]
    verifier = secrets.token_urlsafe(48)
    ch = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    q = {"client_id": cid, "redirect_uri": cb, "response_type": "code", "code_challenge": ch, "code_challenge_method": "S256", "state": "s1", "resource": "https://testserver/mcp", "scope": "clips:read clips:write"}

    def begin(**over):
        return server.get("/authorize", params={**q, **over}, follow_redirects=False).headers.get("location", "")

    assert "evil" not in begin(redirect_uri="https://evil.example/cb")
    assert "invalid_target" in begin(resource="https://elsewhere.example/mcp")
    loc = begin()
    assert loc.startswith("https://testserver/oauth/consent?request=")
    gid = loc.split("=")[1]
    info = client.get(f"/api/oauth/consent/{gid}").json()
    assert info["client"] == "ChatGPT" and info["redirect_host"] == "chatgpt.com" and len(info["scopes"]) == 2
    assert server.get(f"/api/oauth/consent/{gid}").status_code == 401  # needs a signed-in user
    back = client.post(f"/api/oauth/consent/{gid}", json={"approve": True}).json()["redirect"]
    assert back.startswith(cb) and "state=s1" in back
    code = back.split("code=")[1].split("&")[0]
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": cb, "client_id": cid, "code_verifier": verifier}
    assert server.post("/token", data={**form, "code_verifier": "x" * 50}).status_code == 400
    tok = server.post("/token", data=form).json()
    assert not call(server, tok["access_token"], "list_videos")[1]
    assert server.post("/token", data=form).status_code == 400  # codes work once
    new = server.post("/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"], "client_id": cid}).json()
    assert rpc(server, tok["access_token"], "tools/list").status_code == 401 and rpc(server, new["access_token"], "tools/list").status_code == 200
    grant = client.get("/api/mcp").json()["grants"][0]
    assert grant["client"] == "ChatGPT"
    client.delete(f"/api/mcp/grants/{grant['id']}")
    assert rpc(server, new["access_token"], "tools/list").status_code == 401
    gid = begin().split("=")[1]
    assert "access_denied" in client.post(f"/api/oauth/consent/{gid}", json={"approve": False}).json()["redirect"]
