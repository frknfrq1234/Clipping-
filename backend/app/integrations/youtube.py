"""YouTube links: metadata from official endpoints, plus an optional administrator-enabled import."""

import re
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx

from ..errors import AppError
from ..media.ffmpeg import Cancelled

_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"}

UPLOAD_HINT = "To make clips, attach the original file. If it's your video, open YouTube Studio → Content → ⋮ → Download, or use Google Takeout."


def parse_id(url: str) -> str:
    url = url.strip()
    if "://" not in url:
        url = "https://" + url
    try:
        u = urlparse(url)
    except ValueError:
        u = None
    host = (u.hostname or "").lower() if u else ""
    if host not in HOSTS:
        raise AppError("invalid_url", "That isn't a YouTube video link. Paste a link such as https://www.youtube.com/watch?v=…, or upload the file.", 422)
    parts = [p for p in u.path.split("/") if p]
    vid = ""
    if host.endswith("youtu.be"):
        vid = parts[0] if parts else ""
    elif parts[:1] == ["watch"]:
        vid = parse_qs(u.query).get("v", [""])[0]
    elif len(parts) >= 2 and parts[0] in ("shorts", "embed", "live", "v"):
        vid = parts[1]
    if not _ID.match(vid):
        if "list" in parse_qs(u.query) or parts[:1] in (["playlist"], ["channel"], ["c"], ["user"]) or (parts and parts[0].startswith("@")):
            raise AppError("invalid_url", "This link points to a channel or playlist. Open one video and copy its link.", 422)
        raise AppError("invalid_url", "This YouTube link has no valid video ID. Copy the link again from the video page.", 422)
    return vid


def metadata(video_id: str, api_key: str = "") -> dict:
    """Title, author and thumbnail from YouTube's oEmbed; duration too when a Data API key is set."""
    watch = f"https://www.youtube.com/watch?v={video_id}"
    try:
        r = httpx.get("https://www.youtube.com/oembed", params={"url": watch, "format": "json"}, timeout=12)
    except httpx.TransportError as e:
        raise AppError("network_error", "YouTube could not be reached from the server, so the video details weren't loaded. Try again, or upload the file directly.", 502, retryable=True) from e
    if r.status_code in (401, 403):
        raise AppError("youtube_private", "This video is private, or its owner doesn't allow it to be embedded, so it can't be read by link. If it's yours, upload the original file.", 422)
    if r.status_code in (400, 404):
        raise AppError("youtube_not_found", "YouTube has no public video at this link. Check that it's correct and that the video isn't private or deleted.", 422)
    if r.status_code == 429:
        raise AppError("youtube_rate_limited", "YouTube is limiting requests from this server. Wait a few minutes, or upload the file.", 429, retry_after=300)
    if not r.is_success:
        raise AppError("youtube_unavailable", f"YouTube returned an error (HTTP {r.status_code}). Try again later, or upload the file.", 502)
    d = r.json()
    out = {"title": d.get("title", "YouTube video")[:300], "author": (d.get("author_name") or "")[:200], "thumbnail": d.get("thumbnail_url"), "url": watch, "duration": None}
    if api_key:
        try:
            v = httpx.get("https://www.googleapis.com/youtube/v3/videos", params={"part": "contentDetails", "id": video_id, "key": api_key}, timeout=12)
            items = v.json().get("items", []) if v.is_success else []
            if items:
                out["duration"] = iso_duration(items[0]["contentDetails"]["duration"])
        except (httpx.TransportError, KeyError, ValueError):
            pass  # duration is a nicety; the title and thumbnail are already known
    return out


def iso_duration(v: str) -> float | None:
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", v)
    return float(sum(int(x or 0) * k for x, k in zip(m.groups(), (86400, 3600, 60, 1), strict=True))) or None if m else None


def importer_available() -> bool:
    try:
        import yt_dlp  # noqa: F401

        return True
    except ImportError:
        return False


def download(video_id: str, out_dir: Path, *, max_minutes: int, max_bytes: int, progress, cancel: threading.Event) -> Path:
    """Only reached when an administrator has enabled imports and the user confirmed their rights."""
    import yt_dlp
    from yt_dlp.utils import DownloadError

    def hook(d):
        if cancel.is_set():
            raise Cancelled
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        if d.get("status") == "downloading" and total:
            if total > max_bytes:
                raise AppError("too_large", "This video is larger than your remaining storage or the upload limit.", 413)
            progress(min(1.0, d.get("downloaded_bytes", 0) / total))

    opts = {
        "format": "bv*[height<=1080]+ba/b[height<=1080]/b", "merge_output_format": "mp4", "outtmpl": str(out_dir / "source.%(ext)s"),
        "quiet": True, "no_warnings": True, "noprogress": True, "noplaylist": True, "progress_hooks": [hook], "retries": 5, "fragment_retries": 5,
        "socket_timeout": 30, "js_runtimes": {"deno": {}, "node": {}},
    }  # fmt: skip
    from ..config import get_settings

    if "/" in get_settings().ffmpeg_path:
        opts["ffmpeg_location"] = str(Path(get_settings().ffmpeg_path).parent)
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        with yt_dlp.YoutubeDL(opts) as y:
            info = y.extract_info(url, download=False)
            if info.get("is_live"):
                raise AppError("youtube_live", "Live streams can't be imported. Wait until the stream has ended.", 422)
            if (info.get("duration") or 0) > max_minutes * 60:
                raise AppError("too_long", f"This video is longer than the {max_minutes}-minute limit.", 422)
            y.process_ie_result(info, download=True)
    except DownloadError as e:
        if cancel.is_set():
            raise Cancelled from e
        cause = e.exc_info[1] if e.exc_info else None
        if isinstance(cause, AppError):
            raise cause from e
        msg = re.sub(r"\x1b\[[0-9;]*m", "", str(e)).removeprefix("ERROR: ")
        raise AppError("youtube_import_failed", f"YouTube did not allow this video to be fetched ({msg.split(chr(10))[0][:180]}). {UPLOAD_HINT}", 422) from e
    files = [p for p in out_dir.glob("source.*") if p.suffix != ".part"]
    if not files:
        raise AppError("youtube_import_failed", f"YouTube did not return a video file. {UPLOAD_HINT}", 422)
    return max(files, key=lambda p: p.stat().st_size)
