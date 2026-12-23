"""First-pass processing: thumbnail, browser-friendly proxy, speech audio and activity signals."""

import subprocess
import threading
import wave
from pathlib import Path

import numpy as np

from ..config import get_settings
from ..errors import AppError
from .ffmpeg import Cancelled, Progress, normalize_filters, probe, run_ffmpeg

VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mpg", ".mpeg", ".ts", ".mts", ".3gp", ".wmv", ".flv"}
AUDIO_EXTENSIONS = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus"}
MIN_DURATION = 5.0


def validate_video(path: Path, max_minutes: int) -> dict:
    info = probe(path)
    if not info["has_video"] or not info.get("width"):
        raise AppError("no_video_stream", "This file has no video track.", 422)
    if not info["duration"]:
        raise AppError("corrupt_media", "This video has no readable duration. It may be incomplete; export it again and re-upload.", 422)
    if info["duration"] < MIN_DURATION:
        raise AppError("too_short", f"This video is {info['duration']:.1f} seconds long. It needs to be at least {MIN_DURATION:.0f} seconds.", 422)
    if info["duration"] > max_minutes * 60:
        raise AppError("too_long", f"This video is {info['duration'] / 60:.0f} minutes long. The limit is {max_minutes} minutes.", 422)
    return info


def make_thumbnail(src: Path, out: Path, media: dict, at: float | None = None) -> None:
    t = at if at is not None else min(media["duration"] * 0.1, 30)
    vf = ",".join([*normalize_filters(media), "thumbnail=30" if at is None else "null", "scale='min(960,iw)':-2"])
    run_ffmpeg(["-ss", f"{t:.3f}", "-i", str(src), "-map", "0:v:0", "-vf", vf, "-frames:v", "1", "-q:v", "4", str(out)], timeout=180)


def make_proxy(src: Path, out: Path, media: dict, progress: Progress, cancel: threading.Event) -> None:
    """A light H.264 copy: always playable in the browser, quick to seek, and fast to analyse."""
    w, h = media["width"], media["height"]
    scale = min(1.0, 540 / min(w, h))
    pw, ph = max(2, round(w * scale / 2) * 2), max(2, round(h * scale / 2) * 2)
    fps = min(30.0, media["fps"])
    vf = ",".join([*normalize_filters(media), f"scale={pw}:{ph}:flags=bilinear", f"fps={fps:g}"])
    args = ["-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-g", str(round(fps)), "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", "-map_metadata", "-1", str(out)]
    run_ffmpeg(args, duration=media["duration"], progress=progress, cancel=cancel, timeout=max(1800, media["duration"] * 6))


def extract_audio(src: Path, out: Path, media: dict, progress: Progress, cancel: threading.Event) -> None:
    run_ffmpeg(["-i", str(src), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(out)], duration=media["duration"], progress=progress, cancel=cancel, timeout=max(900, media["duration"] * 2))


def read_wav(path: Path, start: float = 0, end: float | None = None) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        sr = w.getframerate()
        w.setpos(min(w.getnframes(), int(start * sr)))
        n = w.getnframes() - w.tell() if end is None else max(0, int((end - start) * sr))
        return np.frombuffer(w.readframes(n), dtype=np.int16)


def audio_energy(path: Path) -> list[float]:
    """Loudness per second in dBFS, floored at -80."""
    out = []
    with wave.open(str(path), "rb") as w:
        sr = w.getframerate()
        while chunk := w.readframes(sr):
            x = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768
            out.append(round(max(-80.0, 20 * float(np.log10(np.sqrt(np.mean(x * x)) + 1e-6))), 1))
    return out


def motion_energy(proxy: Path, duration: float, cancel: threading.Event) -> list[float]:
    """Visual change per second (0..1), measured on tiny greyscale frames."""
    w, h, fps = 64, 36, 2
    cmd = [get_settings().ffmpeg_path, "-v", "error", "-nostdin", "-i", str(proxy), "-an", "-vf", f"fps={fps},scale={w}:{h},format=gray", "-f", "rawvideo", "pipe:1"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    diffs, prev = [], None
    try:
        while len(buf := proc.stdout.read(w * h)) == w * h:
            if cancel.is_set():
                raise Cancelled
            frame = np.frombuffer(buf, dtype=np.uint8).astype(np.int16)
            diffs.append(0.0 if prev is None else float(np.abs(frame - prev).mean() / 255))
            prev = frame
    finally:
        proc.kill()
        proc.wait()
    n = int(np.ceil(duration))
    secs = [diffs[i * fps : (i + 1) * fps] for i in range(n)]
    return [round(max(s), 4) if s else 0.0 for s in secs]
