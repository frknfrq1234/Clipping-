import factories as f
import httpx
import pytest
import respx
from conftest import err
from sqlalchemy import select

from app import queue
from app.integrations import youtube
from app.models import Clip, Job, Project
from app.storage import get_storage


def test_upload_rules(client, admin):
    post = lambda **k: client.post("/api/uploads", json={"filename": "a.mp4", "size": 100, **k})
    assert err(post(filename="notes.pdf")) == "unsupported_format"
    assert err(post(size=10**12)) == "too_large"
    uid = client.get("/api/auth/me").json()["id"]
    admin.patch(f"/api/admin/users/{uid}", json={"quota_gb": 0})
    assert err(post()) == "quota_exceeded"


def test_upload_resumes(client, other):
    u = client.post("/api/uploads", json={"filename": "a.mp4", "size": 10, "fingerprint": "fp"}).json()
    assert client.put(f"/api/uploads/{u['id']}?offset=0", content=b"01234").json()["received"] == 5
    r = client.put(f"/api/uploads/{u['id']}?offset=0", content=b"01234")
    assert err(r) == "offset_mismatch" and r.json()["error"]["data"]["received"] == 5
    again = client.post("/api/uploads", json={"filename": "a.mp4", "size": 10, "fingerprint": "fp"}).json()
    assert again["id"] == u["id"] and again["received"] == 5
    assert err(client.put(f"/api/uploads/{u['id']}?offset=5", content=b"0123456789")) == "part_too_large"
    assert other.get(f"/api/uploads/{u['id']}").status_code == 404
    assert err(client.post("/api/projects", json={"source": "upload", "upload_id": u["id"], "rights_confirmed": True})) == "upload_incomplete"
    assert client.put(f"/api/uploads/{u['id']}?offset=5", content=b"56789").json()["status"] == "complete"


def test_rights_must_be_confirmed(client):
    r = client.post("/api/projects", json={"source": "youtube", "url": "https://youtu.be/dQw4w9WgXcQ", "rights_confirmed": False})
    assert r.status_code == 422 and "permission" in r.json()["error"]["message"]


@pytest.mark.parametrize(
    ("url", "want"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "dQw4w9WgXcQ"), ("youtu.be/dQw4w9WgXcQ?si=1", "dQw4w9WgXcQ"), ("https://m.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"), ("https://www.youtube.com/playlist?list=PL1", None), ("https://www.youtube.com/@someone", None),
        ("https://evil.com/watch?v=dQw4w9WgXcQ", None), ("https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ", None), ("http://169.254.169.254/", None), ("", None), ("https://youtu.be/short", None), ("http://[bad", None),
    ],
)  # fmt: skip
def test_youtube_links(url, want):
    if want:
        assert youtube.parse_id(url) == want
    else:
        with pytest.raises(youtube.AppError):
            youtube.parse_id(url)


OEMBED = "https://www.youtube.com/oembed"


@respx.mock
def test_youtube_project_is_honest_about_access(client):
    respx.get(OEMBED).mock(return_value=httpx.Response(200, json={"title": "My talk", "author_name": "Me", "thumbnail_url": "https://i.ytimg.com/vi/x/hq.jpg"}))
    body = {"source": "youtube", "url": "https://youtu.be/dQw4w9WgXcQ", "rights_confirmed": True}
    p = client.post("/api/projects", json=body).json()
    assert p["title"] == "My talk" and p["status"] == "awaiting_source" and p["job"] is None and "hasn't been accessed" in p["notice"]
    assert err(client.post("/api/projects", json=body)) == "duplicate_project"
    assert err(client.post(f"/api/projects/{p['id']}/process")) == "awaiting_source"


@respx.mock
@pytest.mark.parametrize(("status", "code"), [(401, "youtube_private"), (404, "youtube_not_found"), (429, "youtube_rate_limited"), (500, "youtube_unavailable")])
def test_youtube_errors(client, status, code):
    respx.get(OEMBED).mock(return_value=httpx.Response(status))
    assert err(client.get("/api/youtube/preview", params={"url": "https://youtu.be/dQw4w9WgXcQ"})) == code


@respx.mock
def test_youtube_offline(client):
    respx.get(OEMBED).mock(side_effect=httpx.ConnectError("no route"))
    assert err(client.get("/api/youtube/preview", params={"url": "https://youtu.be/dQw4w9WgXcQ"})) == "network_error"


def test_users_cannot_reach_each_others_things(client, other, db):
    p = f.project(db)
    c = f.exported_clip(db, p)
    for path in (f"projects/{p.id}", f"projects/{p.id}/transcript", f"projects/{p.id}/chat", f"clips/{c.id}", f"clips/{c.id}/download", f"clips/{c.id}/video"):
        assert client.get(f"/api/{path}").status_code == 200, path
        assert other.get(f"/api/{path}").status_code == 404, path
    assert other.delete(f"/api/projects/{p.id}").status_code == 404
    assert other.patch(f"/api/clips/{c.id}", json={"title": "x"}).status_code == 404
    assert other.post(f"/api/projects/{p.id}/clips", json={"start": 0, "end": 10}).status_code == 404


def test_clip_rules(client, db):
    p = f.project(db)
    make = lambda a, b: client.post(f"/api/projects/{p.id}/clips", json={"start": a, "end": b, "render": False})
    assert err(make(0, 1)) == "invalid_range"
    assert err(make(50, 80)) == "invalid_range"
    c = make(5, 20).json()
    assert c["words"] and c["title"] and c["social"]["source"] == "builtin" and c["style"]["hook"]["text"]
    assert err(make(5.1, 20.1)) == "duplicate_clip"


def test_edit_clip(client, db):
    p = f.project(db)
    c = f.exported_clip(db, p)
    cur = client.get(f"/api/clips/{c.id}").json()
    assert cur["stale"] is False
    url = f"/api/clips/{c.id}"
    words = [{**w, "w": "Edited"} if i == 0 else w for i, w in enumerate(cur["words"])]
    r = client.patch(url, json={"words": words, "expected_version": cur["version"]}).json()
    assert r["words"][0]["w"] == "Edited" and r["stale"] is True
    assert err(client.patch(url, json={"title": "z", "expected_version": cur["version"]})) == "edit_conflict"
    # Widening the clip brings in new speech and keeps the edit.
    r = client.patch(url, json={"start": 1, "end": 30}).json()
    assert len(r["words"]) > len(words) and any(w["w"] == "Edited" for w in r["words"])
    assert [w["s"] for w in r["words"]] == sorted(w["s"] for w in r["words"])
    r = client.post(f"{url}/captions/reset").json()
    assert not any(w["w"] == "Edited" for w in r["words"])
    bad = {**cur["style"], "captions": {**cur["style"]["captions"], "color": "red"}}
    assert client.patch(url, json={"style": bad}).status_code == 422
    assert client.patch(url, json={"style": {**cur["style"], "surprise": 1}}).status_code == 422
    r = client.patch(url, json={"social": {"title": "New", "hashtags": ["#One Two", "one two", "three"]}}).json()
    assert r["social"]["hashtags"] == ["OneTwo", "three"] and r["social"]["youtube"]


def test_downloads(client, db):
    p = f.project(db)
    c = f.exported_clip(db, p)
    r = client.get(f"/api/clips/{c.id}/download")
    assert r.status_code == 200 and len(r.content) == 1000 and "A%20clip.mp4" in r.headers["content-disposition"]
    part = client.get(f"/api/clips/{c.id}/video", headers={"range": "bytes=10-19"})
    assert part.status_code == 206 and part.content == b"0123456789"
    assert "-->" in client.get(f"/api/clips/{c.id}/captions.srt").text
    assert err(client.post(f"/api/clips/{c.id}/render")) == "up_to_date"


def test_double_click_makes_one_job(client, db):
    p = f.project(db)
    c = client.post(f"/api/projects/{p.id}/clips", json={"start": 5, "end": 20}).json()
    for _ in range(3):
        assert client.post(f"/api/clips/{c['id']}/render").status_code == 202
    assert len(db.scalars(select(Job).where(Job.clip_id == c["id"])).all()) == 1


def test_subtitle_upload(client, db):
    p = f.project(db)
    srt = b"1\r\n00:00:01,000 --> 00:00:03,000\r\nHello <i>there</i> friend\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,500\r\nSecond line\r\n"
    assert client.post(f"/api/projects/{p.id}/subtitles", files={"file": ("a.srt", srt)}).json()["words"] == 5
    t = client.get(f"/api/projects/{p.id}/transcript").json()
    assert [w["w"] for w in t["words"]] == ["Hello", "there", "friend", "Second", "line"] and t["engine"] == "uploaded subtitles"
    assert err(client.post(f"/api/projects/{p.id}/subtitles", files={"file": ("a.srt", b"junk")})) == "bad_subtitles"


def test_delete_project_removes_files_and_jobs(client, db):
    p = f.project(db)
    f.exported_clip(db, p)
    client.post(f"/api/projects/{p.id}/clips", json={"start": 30, "end": 45})
    folder = get_storage().path(f"projects/{p.id}")
    assert folder.exists()
    assert client.delete(f"/api/projects/{p.id}").status_code == 204
    assert not folder.exists()
    db.expire_all()
    for m in (Project, Clip, Job):
        assert not db.scalars(select(m)).all()


def test_search_treats_wildcards_literally(client, db):
    f.project(db, title="100% real")
    f.project(db, title="Another")
    assert client.get("/api/projects", params={"q": "%"}).json()["total"] == 1


def test_queue_recovers_lost_jobs_but_never_replays_posts(client, db):
    from datetime import timedelta

    from app.db import utcnow

    p = f.project(db)
    uid = f.user_id(db)
    a, _ = queue.enqueue(db, "process", user_id=uid, project_id=p.id, dedupe_key="a")
    b, _ = queue.enqueue(db, "publish", user_id=uid, dedupe_key="b", payload={"post_id": "none"}, max_attempts=1)
    assert {queue.claim(db, "w").id, queue.claim(db, "w").id} == {a.id, b.id} and queue.claim(db, "w") is None
    for j in (a, b):
        j.heartbeat_at = utcnow() - timedelta(minutes=5)
    db.commit()
    assert set(queue.reap_stale(db)) == {a.id, b.id}
    db.expire_all()
    assert (a.status, b.status) == ("queued", "failed")
    # The worker that lost its lease can't write a result over the new one.
    assert not queue.finish(db, a.id, "w", status="succeeded")


def test_dashboard_and_jobs(client, db):
    p = f.project(db)
    c = f.exported_clip(db, p)
    j, _ = queue.enqueue(db, "render", user_id=p.user_id, project_id=p.id, clip_id=c.id, dedupe_key=f"render:{c.id}")
    j.status, j.error_message = "failed", "boom"
    from app.db import utcnow

    j.finished_at = utcnow()
    db.commit()
    d = client.get("/api/dashboard").json()
    assert d["stats"]["videos_processed"] == 1 and d["stats"]["clips"] == 1 and d["storage"]["used"] == 1000 and d["workers_online"] == 0
    assert d["failed_jobs"][0]["error_message"] == "boom"
    assert client.post(f"/api/jobs/{j.id}/retry").status_code == 202
    d = client.get("/api/dashboard").json()
    assert d["failed_jobs"] == [] and len(d["active_jobs"]) == 1
    assert client.post(f"/api/jobs/{d['active_jobs'][0]['id']}/cancel").json()["status"] == "cancelled"
    assert client.get(f"/api/clips/{c.id}").json()["status"] == "ready"  # the old export is still there


def test_unknown_api_paths_are_json(client):
    assert err(client.get("/api/nope")) == "not_found"
