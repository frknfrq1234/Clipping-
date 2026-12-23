"""The real pipeline on a real (generated) video: upload -> process -> render -> download.

Speech recognition is swapped for a fixed transcript; test_whisper covers the real engine."""

import json
import os
import subprocess
from pathlib import Path

import factories as f
import pytest
from conftest import err
from sqlalchemy import select

from app import queue, service
from app.config import get_settings
from app.media.ffmpeg import probe
from app.media.style import ClipStyle, chunk_words
from app.models import Clip, Job, Project
from app.speech import transcribe
from app.storage import get_storage
from app.worker import Worker

pytestmark = pytest.mark.media


def ff(*args):
    subprocess.run([get_settings().ffmpeg_path, "-y", "-v", "error", *map(str, args)], check=True)


@pytest.fixture(scope="session")
def video(tmp_path_factory):
    p = tmp_path_factory.mktemp("v") / "talk.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=60", "-f", "lavfi", "-i", "sine=f=220:d=60", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", p)
    return p


@pytest.fixture
def speech(monkeypatch):
    calls = []

    def fake(audio, a, b, *rest):
        calls.append((a, b))
        return f.words(), "en"

    monkeypatch.setattr(transcribe, "_local", fake)
    return calls


def upload(client, path, name="talk.mp4", **opts):
    data = path.read_bytes()
    u = client.post("/api/uploads", json={"filename": name, "size": len(data), "fingerprint": f"fp{len(data)}"}).json()
    step = 400_000
    for i in range(0, len(data), step):
        r = client.put(f"/api/uploads/{u['id']}?offset={i}", content=data[i : i + step])
        assert r.status_code == 200, r.text
    return client.post("/api/projects", json={"source": "upload", "upload_id": u["id"], "rights_confirmed": True, "options": {"target_duration": 15, "clip_count": 2, "provider": "builtin", **opts}})


def work(db, limit=20):
    w = Worker()
    for _ in range(limit):
        job = queue.claim(db, w.id)
        if not job:
            break
        w.execute(job)
    db.expire_all()


def test_whole_pipeline(client, db, video, speech):
    p = upload(client, video).json()
    assert p["duration"] == pytest.approx(60, abs=0.2) and p["title"] == "talk" and p["estimated_clips"] == 2 and p["job"]["status"] == "queued"
    assert client.get(p["thumbnail"]).headers["content-type"] == "image/jpeg"
    dup = client.post("/api/uploads", json={"filename": "talk.mp4", "size": video.stat().st_size, "fingerprint": f"fp{video.stat().st_size}"}).json()
    assert dup["received"] == 0  # the first upload was consumed
    work(db)
    d = client.get(f"/api/projects/{p['id']}").json()
    assert d["status"] == "ready", d["error_message"]
    assert d["transcript_status"] == "ready" and d["analysis_provider"] == "Built-in analyser" and 1 <= len(d["clips"]) <= 2 and speech
    for c in d["clips"]:
        assert c["status"] == "ready", c["error_message"]
        assert c["output"]["width"] == 1080 and c["output"]["height"] == 1920 and c["reason"] and c["score"] is not None
        file = get_storage().root / "dl.mp4"
        file.write_bytes(client.get(c["download"]).content)
        info = probe(file)
        assert (info["width"], info["height"], info["has_audio"]) == (1080, 1920, True) and info["duration"] == pytest.approx(c["duration"], abs=0.2)
        raw = json.loads(subprocess.run([get_settings().ffprobe_path, "-v", "error", "-show_streams", "-of", "json", str(file)], capture_output=True, check=True).stdout)
        assert {s["codec_name"] for s in raw["streams"]} == {"h264", "aac"}
    spans = sorted((c["start"], c["end"]) for c in d["clips"])
    assert all(a[1] <= b[0] + 0.01 for a, b in zip(spans, spans[1:]))
    # Editing marks the export as outdated; exporting again replaces the file.
    c = d["clips"][0]
    old = db.get(Clip, c["id"]).output_key
    cur = client.get(f"/api/clips/{c['id']}").json()
    style = cur["style"] | {"layout": {"mode": "fit"}, "progress_bar": {"enabled": True}, "watermark": {"enabled": True, "text": "@me {\\b1} 100%"}, "captions": {**cur["style"]["captions"], "font": "bebas", "animation": "reveal"}}
    assert client.patch(f"/api/clips/{c['id']}", json={"style": style, "title": "Edited"}).json()["stale"]
    client.post(f"/api/clips/{c['id']}/preview")
    client.post(f"/api/clips/{c['id']}/render")
    work(db)
    now = client.get(f"/api/clips/{c['id']}").json()
    assert now["status"] == "ready" and not now["stale"] and now["preview"] and client.get(now["preview"]).status_code == 200
    assert not get_storage().exists(old) and get_storage().exists(db.get(Clip, c["id"]).output_key)


def test_music_and_silent_source(client, db, tmp_path, speech):
    silent, song = tmp_path / "silent.mp4", tmp_path / "song.mp3"
    ff("-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=20", "-c:v", "libx264", "-preset", "ultrafast", silent)
    ff("-f", "lavfi", "-i", "sine=f=440:d=4", song)
    assert client.post("/api/music", files={"file": ("a.mp3", song.read_bytes())}, data={"name": "Song"}).status_code == 422  # licence note is required
    assert err(client.post("/api/music", files={"file": ("a.mp3", b"nonsense")}, data={"license_note": "mine"})) == "unsupported_format"
    m = client.post("/api/music", files={"file": ("a.mp3", song.read_bytes())}, data={"name": "Song", "license_note": "I composed it"}).json()
    p = upload(client, silent, "silent.mp4", target_duration=10, clip_count=1).json()
    work(db)
    d = client.get(f"/api/projects/{p['id']}").json()
    assert d["status"] == "ready" and d["transcript_status"] == "no_speech" and "no audio" in d["notice"] and not speech
    c = d["clips"][0]
    assert c["status"] == "ready", c["error_message"]
    style = client.get(f"/api/clips/{c['id']}").json()["style"]
    client.patch(f"/api/clips/{c['id']}", json={"style": {**style, "audio": {"music_id": m["id"], "music_volume": 0.5}}})
    client.post(f"/api/clips/{c['id']}/render")
    work(db)
    assert client.get(f"/api/clips/{c['id']}").json()["status"] == "ready"
    assert err(client.delete(f"/api/music/{m['id']}")) == "in_use"


def test_bad_files_are_refused_at_once(client, tmp_path, db):
    junk = tmp_path / "x.mp4"
    junk.write_bytes(os.urandom(5000))
    r = upload(client, junk)
    assert r.status_code in (415, 422) and r.json()["error"]["message"]
    audio = tmp_path / "a.mp4"
    ff("-f", "lavfi", "-i", "sine=d=5", "-c:a", "aac", audio)
    assert upload(client, audio).status_code in (415, 422)
    assert not db.scalars(select(Project)).all()


def test_failure_keeps_progress_and_retry_resumes(client, db, video, monkeypatch):
    boom = {"on": True}

    def flaky(*a):
        if boom["on"]:
            raise RuntimeError("engine crashed")
        return f.words(), "en"

    monkeypatch.setattr(transcribe, "_local", flaky)
    p = upload(client, video, auto_create=False).json()
    job = db.scalar(select(Job))
    job.max_attempts = 1
    db.commit()
    work(db)
    d = client.get(f"/api/projects/{p['id']}").json()
    assert d["status"] == "failed" and d["error_message"] and "engine crashed" not in d["error_message"]
    assert client.get("/api/dashboard").json()["failed_jobs"][0]["type"] == "process"
    done = db.get(Project, p["id"]).steps_done
    assert {"proxy", "audio", "signals"} <= set(done)
    from app import worker

    boom["on"] = False
    monkeypatch.setattr(worker.ingest, "make_proxy", lambda *a: pytest.fail("the finished step ran again"))
    assert client.post(f"/api/jobs/{job.id}/retry").status_code == 202
    work(db)
    d = client.get(f"/api/projects/{p['id']}").json()
    assert d["status"] == "ready" and d["moments"] and not d["clips"]


def test_cancel_while_rendering(client, db, video, speech):
    p = upload(client, video, auto_create=False).json()
    work(db)
    c = client.post(f"/api/projects/{p['id']}/clips", json={"start": 0, "end": 50}).json()
    w = Worker()
    job = queue.claim(db, w.id)
    import threading

    t = threading.Thread(target=w.execute, args=(job,))
    t.start()
    while job.id not in w.active:
        pass
    assert client.post(f"/api/jobs/{job.id}/cancel").json()["cancel_requested"]
    w._heartbeat()
    t.join(20)
    db.expire_all()
    assert not t.is_alive() and db.get(Job, job.id).status == "cancelled" and db.get(Clip, c["id"]).status == "draft"


def test_whisper(client, db, tmp_path):
    """The real speech engine, when a model is available (WHISPER_TEST_MODEL)."""
    model, wav = os.environ.get("WHISPER_TEST_MODEL"), os.environ.get("WHISPER_TEST_AUDIO")
    if not model or not wav:
        pytest.skip("set WHISPER_TEST_MODEL and WHISPER_TEST_AUDIO")
    import threading

    from app.media import ingest

    p16 = tmp_path / "a.wav"
    ff("-i", wav, "-t", "30", "-ac", "1", "-ar", "16000", p16)
    states = []
    res = transcribe.transcribe(p16, ingest.audio_energy(p16), 30, engine="local", model=model, language=None, api_key="", resume=None, on_chunk=states.append, progress=lambda x: None, cancel=threading.Event())
    assert res["language"] == "en" and len(res["words"]) > 30 and states
    assert all(a["s"] <= b["s"] for a, b in zip(res["words"], res["words"][1:]))


def test_caption_overlay_is_injection_safe():
    from app.media.captions import build_ass

    st = ClipStyle.model_validate({"hook": {"text": "{\\p1}evil\\N"}})
    ass = build_ass([{"w": "{\\an9}hi", "s": 0, "e": 1}], st, 0, 5)
    assert "{\\p1}" not in ass and "{\\an9}" not in ass and "\\AN9" not in ass


def test_unpunctuated_sentences_are_split_at_capitals():
    from app.speech.transcribe import to_segments

    text = "It took eleven months The office moved last month Let me tell you a story about Paul and I agree"
    words = [{"w": w, "s": i * 0.3, "e": i * 0.3 + 0.28} for i, w in enumerate(text.split())]
    assert [s["text"] for s in to_segments(words)] == ["It took eleven months", "The office moved last month", "Let me tell you a story about Paul and I agree"]


def test_line_breaks_match_the_shared_vectors():
    from app.media.style import line_breaks

    for case in json.loads((Path(__file__).parent / "break_vectors.json").read_text()):
        assert sorted(line_breaks(case["widths"], case["space"], case["limit"])) == case["breaks"]


def test_chunking_matches_the_shared_vectors():
    """The browser preview has its own copy of this function; both must pass the same cases."""

    for case in json.loads((Path(__file__).parent / "caption_vectors.json").read_text()):
        assert [[w["w"] for w in c] for c in chunk_words(case["words"], case["max_words"])] == case["chunks"]


def test_service_settings_reach_the_renderer(admin):
    assert admin.put("/api/admin/settings", json={"render_crf": 99}).status_code == 422
    assert admin.put("/api/admin/settings", json={"nope": 1}).status_code == 422
    assert admin.put("/api/admin/settings", json={"render_crf": 24}).json()["settings"]["render_crf"] == 24
    assert service.MAX_CLIP == 180
