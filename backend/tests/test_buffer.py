"""Buffer is replaced by a small stateful stand-in that follows its documented protocol."""

import base64
import json
from datetime import UTC, datetime, timedelta

import factories as f
import httpx
import pytest
import respx
from conftest import err
from sqlalchemy import select

from app.models import Job, SocialPost
from app.worker import Worker


class FakeBuffer:
    def __init__(self, router):
        self.data, self.posts, self.uploads = b"", [], 0
        self.drop_once = self.lose_post = False
        self.reject = None
        self.channels = [
            {"id": "yt", "name": "mychan", "displayName": "My Channel", "service": "youtube", "type": "channel", "isDisconnected": False, "isLocked": False, "isQueuePaused": False},
            {"id": "ig", "name": "me", "displayName": None, "service": "instagram", "type": "business", "isDisconnected": False, "isLocked": False, "isQueuePaused": True},
            {"id": "igp", "name": "personal", "service": "instagram", "type": "profile", "isDisconnected": False},
            {"id": "gone", "name": "old", "service": "facebook", "type": "page", "isDisconnected": True},
            {"id": "li", "name": "work", "service": "linkedin", "type": "page", "isDisconnected": False},
        ]
        router.post("https://api.buffer.com").mock(side_effect=self.gql)
        router.route(url__startswith="https://uploads.buffer.com/uploads").mock(side_effect=self.tus)

    def gql(self, req):
        if req.headers["authorization"] != "Bearer buffer-key-good":
            return httpx.Response(401, json={"error": "Unauthorized"})
        q = json.loads(req.content)
        ok = lambda d: httpx.Response(200, json={"data": d})
        if "createPost" in q["query"]:
            if self.lose_post:
                self.posts.append(q["variables"]["input"])
                raise httpx.ReadTimeout("gone")
            if self.reject:
                return ok({"createPost": {"__typename": "InvalidInputError", "message": self.reject}})
            self.posts.append(q["variables"]["input"])
            return ok({"createPost": {"__typename": "PostActionSuccess", "post": {"id": f"p{len(self.posts)}", "status": "scheduled", "dueAt": "2027-01-02T10:00:00.000Z"}}})
        if "post(input" in q["query"]:
            return ok({"post": {"id": q["variables"]["id"], "status": "sent", "externalLink": "https://youtu.be/abc", "notificationStatus": None, "error": None}})
        if "channels(" in q["query"]:
            return ok({"channels": self.channels})
        return ok({"account": {"id": "acc", "email": "me@example.com", "organizations": [{"id": "org", "name": "Mine"}]}})

    def tus(self, req):
        if req.method == "POST":
            self.uploads, self.size, self.data = self.uploads + 1, int(req.headers["upload-length"]), b""
            meta = dict(x.split(" ") for x in req.headers["upload-metadata"].split(","))
            assert base64.b64decode(meta["organizationId"]) == b"org"
            return httpx.Response(201, headers={"location": "/uploads/u1"})
        if req.method == "HEAD":
            return httpx.Response(200, headers={"upload-offset": str(len(self.data))})
        assert int(req.headers["upload-offset"]) == len(self.data)
        if self.drop_once:
            self.drop_once = False
            self.data = req.content[:300]
            raise httpx.ReadError("dropped")
        self.data += req.content
        if len(self.data) == self.size:
            return httpx.Response(200, json={"id": f"asset{self.uploads}", "status": "ready"}, headers={"upload-offset": str(self.size)})
        return httpx.Response(204, headers={"upload-offset": str(len(self.data))})


@pytest.fixture
def fake():
    with respx.mock(assert_all_called=False) as r:
        fake = FakeBuffer(r)
        fake.router = r
        yield fake


@pytest.fixture
def ready(client, db, fake):
    assert client.put("/api/buffer", json={"key": "buffer-key-good"}).status_code == 200
    return f.exported_clip(db, f.project(db))


def run_jobs(db):
    from app import queue

    w = Worker()
    while job := queue.claim(db, w.id):
        w.execute(job)
    db.expire_all()


def send(client, clip, *targets, **kw):
    return client.post("/api/posts", json={"clip_id": clip.id, "targets": [{"channel_id": t} if isinstance(t, str) else t for t in targets], **kw})


def test_connect(client, fake):
    assert err(client.put("/api/buffer", json={"key": "wrong-key-123"})) == "buffer_auth_failed"
    assert client.get("/api/buffer").json()["connected"] is False
    b = client.put("/api/buffer", json={"key": "buffer-key-good"}).json()
    assert b["connected"] and b["email"] == "me@example.com" and "buffer-key-good" not in json.dumps(b)
    by = {c["id"]: c for c in b["channels"]}
    assert by["ig"]["queue_paused"] and by["gone"]["disconnected"] and not by["li"]["supported"] and by["igp"]["scheduling"] == ["notification"]


def test_queue_by_default_and_confirmed_only_by_buffer(client, db, fake, ready):
    r = send(client, ready, {"channel_id": "yt", "title": "Hello", "text": "desc", "privacy": "unlisted"}, "ig")
    assert r.status_code == 202 and [p["status"] for p in r.json()] == ["pending", "pending"]
    run_jobs(db)
    posts = client.get("/api/posts").json()
    assert {p["status"] for p in posts} == {"confirmed"} and all(p["buffer_post_id"] and p["confirmed_at"] for p in posts)
    assert fake.data == b"0123456789" * 100
    yt = next(p for p in fake.posts if p["channelId"] == "yt")
    assert yt["mode"] == "addToQueue" and yt["metadata"]["youtube"] == {"title": "Hello", "categoryId": "22", "privacy": "unlisted", "madeForKids": False, "type": "short"} and yt["assets"] == [{"video": {"id": "asset1"}}]
    assert next(p for p in fake.posts if p["channelId"] == "ig")["metadata"]["instagram"]["type"] == "reel"
    assert err(send(client, ready, "yt")) == "already_sent"
    assert send(client, ready, "yt", allow_repeat=True).status_code == 202
    n = fake.uploads
    run_jobs(db)
    assert fake.uploads == n  # the uploaded file is reused
    refreshed = client.post("/api/posts/refresh").json()
    assert all(p["buffer_status"] == "sent" and p["link"] == "https://youtu.be/abc" for p in refreshed)


def test_upload_resumes_after_a_drop(client, db, fake, ready):
    fake.drop_once = True
    send(client, ready, "yt")
    run_jobs(db)
    assert fake.data == b"0123456789" * 100 and client.get("/api/posts").json()[0]["status"] == "confirmed"


def test_rejection_shows_buffers_reason_and_can_be_retried(client, db, fake, ready):
    fake.reject = "Your queue is full (10 posts)."
    send(client, ready, "yt")
    run_jobs(db)
    p = client.get("/api/posts").json()[0]
    assert p["status"] == "failed" and "queue is full" in p["error_message"] and p["buffer_post_id"] is None
    fake.reject = None
    assert client.post(f"/api/posts/{p['id']}/retry").status_code == 202
    run_jobs(db)
    assert client.get("/api/posts").json()[0]["status"] == "confirmed"


def test_unconfirmed_post_is_never_resent_automatically(client, db, fake, ready):
    fake.lose_post = True
    send(client, ready, "yt")
    run_jobs(db)
    p = client.get("/api/posts").json()[0]
    assert p["status"] == "unknown" and "can't tell" in p["error_message"] and len(fake.posts) == 1
    assert err(client.post(f"/api/posts/{p['id']}/retry")) == "buffer_unconfirmed"
    job = db.scalar(select(Job).where(Job.type == "publish"))
    assert err(client.post(f"/api/jobs/{job.id}/retry")) == "buffer_unconfirmed"
    assert len(fake.posts) == 1


def test_rules_before_sending(client, db, fake, ready):
    assert err(send(client, ready, "gone")) == "channel_disconnected"
    assert err(send(client, ready, "li")) == "channel_unsupported"
    assert err(send(client, ready, "nope")) == "channel_unknown"
    assert err(send(client, ready, "igp")) == "scheduling_unsupported"
    assert err(send(client, ready, "yt", mode="shareNow")) == "confirm_needed"
    assert err(send(client, ready, "yt", mode="customScheduled")) == "due_missing"
    assert err(send(client, ready, "yt", mode="customScheduled", due_at="2020-01-01T00:00:00Z")) == "due_past"
    assert err(send(client, ready, {"channel_id": "yt", "text": "a <b>"})) == "bad_characters"
    assert err(send(client, ready, {"channel_id": "ig", "text": "x" * 2201})) == "text_too_long"
    client.patch(f"/api/clips/{ready.id}", json={"start": 6})
    assert err(send(client, ready, "yt")) == "clip_stale"
    assert not db.scalars(select(SocialPost)).all() and not fake.posts


def test_custom_schedule(client, db, fake, ready):
    when = datetime.now(UTC) + timedelta(days=1)
    send(client, ready, "yt", mode="customScheduled", due_at=when.isoformat())
    run_jobs(db)
    assert fake.posts[0]["dueAt"].startswith(when.strftime("%Y-%m-%dT%H:%M")) and fake.posts[0]["dueAt"].endswith("Z")


def test_not_connected(client, db):
    c = f.exported_clip(db, f.project(db))
    assert err(send(client, c, "yt")) == "buffer_not_connected"


def test_oauth_flow_and_single_use_refresh(admin, client, db, fake):
    assert err(client.post("/api/buffer/oauth")) == "buffer_oauth_unavailable"
    admin.put("/api/admin/settings", json={"buffer_client_id": "cid", "buffer_client_secret": "shh"})
    url = httpx.URL(client.post("/api/buffer/oauth").json()["url"])
    assert url.host == "auth.buffer.com" and url.params["code_challenge_method"] == "S256"
    tok = fake.router.post("https://auth.buffer.com/token").mock(return_value=httpx.Response(200, json={"access_token": "buffer-key-good", "refresh_token": "r1", "expires_in": 60}))
    bad = client.get("/api/buffer/callback", params={"state": "forged", "code": "c"}, follow_redirects=False)
    assert "buffer_error" in bad.headers["location"] and not tok.called
    r = client.get("/api/buffer/callback", params={"state": url.params["state"], "code": "c"}, follow_redirects=False)
    assert "buffer_connected" in r.headers["location"] and b"code_verifier" in tok.calls[0].request.content
    tok.mock(return_value=httpx.Response(200, json={"access_token": "buffer-key-good", "refresh_token": "r2", "expires_in": 3600}))
    client.post("/api/buffer/refresh")
    client.post("/api/buffer/refresh")
    assert tok.call_count == 2 and b"refresh_token=r1" in tok.calls[1].request.content
