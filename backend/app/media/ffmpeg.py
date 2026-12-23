"""Thin, cancellable wrappers around ffmpeg and ffprobe."""

import json
import logging
import subprocess
import tempfile
import threading
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

from ..config import get_settings
from ..errors import AppError

log = logging.getLogger("viralclip.media")

Progress = Callable[[float], None]


class Cancelled(Exception):
    pass


def run_ffmpeg(args: list[str], *, duration: float | None = None, progress: Progress | None = None, cancel: threading.Event | None = None, timeout: float | None = None, code: str = "ffmpeg_failed") -> str:
    """Run ffmpeg, report 0..1 progress, stop promptly on cancel. Returns stderr."""
    cmd = [get_settings().ffmpeg_path, "-hide_banner", "-nostdin", "-y", "-loglevel", "info", "-nostats", "-progress", "pipe:1", *args]
    with tempfile.TemporaryFile("w+", errors="replace") as err:
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err, text=True, bufsize=1)
        except FileNotFoundError as e:
            raise AppError("ffmpeg_missing", "FFmpeg is not installed on the processing server.", 503) from e
        done = threading.Event()
        timed_out = threading.Event()

        def watchdog():
            waited = 0.0
            while not done.wait(0.5):
                waited += 0.5
                if (cancel and cancel.is_set()) or (timeout and waited > timeout):
                    if not (cancel and cancel.is_set()):
                        timed_out.set()
                    proc.kill()
                    return

        t = threading.Thread(target=watchdog, daemon=True)
        t.start()
        try:
            for line in proc.stdout:
                if progress and duration and line.startswith("out_time_us="):
                    try:
                        progress(min(1.0, max(0.0, int(line.split("=", 1)[1]) / 1e6 / duration)))
                    except ValueError:
                        pass  # "N/A" before the first frame
            rc = proc.wait()
        finally:
            done.set()
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            t.join()
        err.seek(0)
        stderr = err.read()
    if cancel and cancel.is_set():
        raise Cancelled
    if timed_out.is_set():
        raise AppError("media_timeout", "Processing this video took too long and was stopped.", 500, retryable=True)
    if rc != 0:
        log.error("ffmpeg exit %s: %s", rc, stderr[-3000:])
        raise _explain(stderr, code)
    return stderr


def _explain(stderr: str, code: str) -> AppError:
    tail = stderr[-6000:]
    if "No space left on device" in tail:
        return AppError("insufficient_storage", "The server ran out of disk space while processing this video.", 507)
    if "Invalid data found when processing input" in tail or "moov atom not found" in tail:
        return AppError("corrupt_media", "This file is damaged or incomplete, so it can't be decoded. Export it again and re-upload.", 422)
    if "Decoder not found" in tail or "Unknown decoder" in tail or "no decoder found" in tail.lower():
        return AppError("unsupported_codec", "This video uses a codec the server can't decode. Convert it to H.264 MP4 and re-upload.", 422)
    last = next((ln.strip() for ln in reversed(tail.splitlines()) if ln.strip()), "unknown error")
    return AppError(code, f"FFmpeg could not finish: {last[:240]}", 500, retryable=True)


def probe(path: Path) -> dict:
    """Validated facts about a media file. Raises AppError when it isn't usable media."""
    cmd = [get_settings().ffprobe_path, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except FileNotFoundError as e:
        raise AppError("ffmpeg_missing", "FFprobe is not installed on the processing server.", 503) from e
    except subprocess.TimeoutExpired as e:
        raise AppError("corrupt_media", "This file could not be read in a reasonable time.", 422) from e
    if res.returncode != 0:
        raise AppError("unsupported_format", "This file isn't a readable video. Use MP4, MOV, MKV or WebM.", 422)
    data = json.loads(res.stdout or "{}")
    streams = data.get("streams", [])
    # Cover art in audio files shows up as a video stream; ignore it.
    video = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = data.get("format", {})
    duration = _f(fmt.get("duration")) or _f((video or {}).get("duration")) or _f((audio or {}).get("duration"))
    out = {"duration": duration, "format": fmt.get("format_name", ""), "has_video": video is not None, "has_audio": audio is not None, "audio_codec": (audio or {}).get("codec_name")}
    if video:
        w, h = int(video.get("width") or 0), int(video.get("height") or 0)
        sar = _ratio(video.get("sample_aspect_ratio"), 1.0)
        if abs(sar - 1) > 0.01:
            w = round(w * sar)
        rotation = next((int(float(d["rotation"])) for d in video.get("side_data_list", []) if "rotation" in d), int(video.get("tags", {}).get("rotate", 0) or 0))
        if abs(rotation) % 180 == 90:
            w, h = h, w
        out |= {"width": w, "height": h, "video_codec": video.get("codec_name"), "rotation": rotation, "fps": round(_ratio(video.get("avg_frame_rate")) or _ratio(video.get("r_frame_rate")) or 30, 3), "hdr": video.get("color_transfer") in ("smpte2084", "arib-std-b67")}
    return out


def _f(v) -> float | None:
    try:
        return float(v) if v is not None and float(v) > 0 else None
    except ValueError:
        return None


def _ratio(v, default=0.0) -> float:
    try:
        a, b = str(v).replace(":", "/").split("/")
        return float(a) / float(b) if float(b) and float(a) else default
    except ValueError:
        return default


@lru_cache
def available_filters() -> frozenset[str]:
    try:
        res = subprocess.run([get_settings().ffmpeg_path, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return frozenset()
    return frozenset(p[1] for ln in res.stdout.splitlines() if len(p := ln.split()) >= 3 and "->" in p[2])


def ffmpeg_version() -> str | None:
    try:
        res = subprocess.run([get_settings().ffmpeg_path, "-version"], capture_output=True, text=True, timeout=10)
        return res.stdout.split()[2] if res.returncode == 0 else None
    except (OSError, IndexError, subprocess.TimeoutExpired):
        return None


def normalize_filters(media: dict) -> list[str]:
    """Filters that turn any source into square-pixel SDR yuv420p, in display orientation."""
    f = []
    if media.get("hdr") and "zscale" in available_filters():
        # Phones record HLG by default; without tone mapping the result looks washed out.
        f.append("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv")
    f.append("scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p")
    return f
