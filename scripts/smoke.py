#!/usr/bin/env python3
"""End-to-end check of a running ViralClip: sign up, upload a video, wait for clips, download an MP4.

    python scripts/smoke.py http://localhost:3000 my-video.mp4

It uses no third-party packages. It creates a test account and deletes the video afterwards; an
administrator can delete the account under Admin > Users.
Exits with status 1 and the server's own message if any step fails.
"""

import json
import secrets
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE, VIDEO = sys.argv[1].rstrip("/"), Path(sys.argv[2])
TIMEOUT = int(sys.argv[3]) if len(sys.argv) > 3 else 900
cookie = ""


def call(method: str, path: str, body=None, raw: bytes | None = None):
    global cookie
    headers = {"Cookie": cookie, "Sec-Fetch-Site": "same-origin"}
    data = raw
    if raw is not None:
        headers["Content-Type"] = "application/octet-stream"
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    req = urllib.request.Request(path if path.startswith("http") else BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            if "set-cookie" in r.headers:
                cookie = r.headers["set-cookie"].split(";")[0]
            out = r.read()
            return json.loads(out) if out and "json" in r.headers.get("content-type", "") else out
    except urllib.error.HTTPError as e:
        sys.exit(f"FAILED {method} {path}: HTTP {e.code} {e.read().decode(errors='replace')[:500]}")


def step(text: str) -> None:
    print(f"[{time.time() - began:6.1f}s] {text}", flush=True)


began = time.time()
step(f"health: {call('GET', '/api/health')}")
password = secrets.token_urlsafe(18)
email = f"smoke-{secrets.token_hex(5)}@example.com"
call("POST", "/api/auth/register", {"name": "Smoke test", "email": email, "password": password})
step("account created")

data = VIDEO.read_bytes()
up = call("POST", "/api/uploads", {"filename": VIDEO.name, "size": len(data)})
while up["received"] < len(data):
    at = up["received"]
    up = call("PUT", f"/api/uploads/{up['id']}?offset={at}", raw=data[at : at + up["part_size"]])
step(f"uploaded {len(data) / 1e6:.1f} MB")

project = call("POST", "/api/projects", {"source": "upload", "upload_id": up["id"], "title": "Smoke test", "rights_confirmed": True, "allow_duplicate": False, "options": {"target_duration": 15, "clip_count": 1}})
last = ""
while True:
    p = call("GET", f"/api/projects/{project['id']}")
    clips = [c for c in call("GET", "/api/clips") if c["project_id"] == project["id"]]
    now = f"video {p['status']}, transcript {p['transcript_status']}, clips {[c['status'] for c in clips]}"
    if now != last:
        step(now)
        last = now
    if p["status"] == "failed" or any(c["status"] == "failed" for c in clips):
        sys.exit("FAILED: " + json.dumps({"project": p.get("error_message") or p.get("error"), "clips": [c.get("error_message") or c.get("error") for c in clips]}))
    if p["status"] == "ready" and clips and all(c["status"] == "ready" for c in clips):
        break
    if time.time() - began > TIMEOUT:
        sys.exit(f"FAILED: not finished after {TIMEOUT} s ({now})")
    time.sleep(2)

mp4 = call("GET", f"/api/clips/{clips[0]['id']}/download")
if mp4[4:8] != b"ftyp":
    sys.exit("FAILED: the download is not an MP4 file")
Path("smoke.mp4").write_bytes(mp4)
step(f"downloaded “{clips[0]['title']}”, {len(mp4) / 1e6:.1f} MB, to smoke.mp4")
call("DELETE", f"/api/projects/{project['id']}")
step(f"test video deleted. All good. (Test account: {email})")
