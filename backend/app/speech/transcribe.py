"""Speech to text with word timestamps.

Long audio is cut into chunks at quiet points. Each finished chunk is handed to ``on_chunk`` so the
caller can save it, and a retry continues from the last saved chunk.
"""

import logging
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx
import numpy as np

from ..config import get_settings
from ..errors import AppError
from ..media.ffmpeg import Cancelled
from ..media.ingest import read_wav

log = logging.getLogger("viralclip.speech")
CHUNK = 600  # seconds
SR = 16000

_models: dict[str, object] = {}
_model_lock = threading.Lock()


def plan_chunks(energy: list[float], duration: float) -> list[tuple[float, float]]:
    """Split at the quietest second within 20 s of each 10-minute mark, so words aren't cut in half."""
    cuts, t = [0.0], CHUNK
    while duration - t > 60:
        lo, hi = max(0, t - 20), min(len(energy), t + 20)
        window = energy[lo:hi]
        cut = float(lo + int(np.argmin(window)) + 0.5) if window else float(t)
        cuts.append(cut)
        t = int(cut) + CHUNK
    return list(zip(cuts, [*cuts[1:], duration], strict=True))


def local_available() -> tuple[bool, str]:
    try:
        import faster_whisper

        return True, f"faster-whisper {faster_whisper.__version__}"
    except ImportError:
        return False, "faster-whisper is not installed"


def _load(name: str):
    with _model_lock:
        if name not in _models:
            from faster_whisper import WhisperModel

            s = get_settings()
            log.info("loading speech model %s", name)
            try:
                model = WhisperModel(name, device=s.whisper_device, compute_type=s.whisper_compute_type, download_root=str(s.data_dir / "models"))
            except Exception as e:
                raise AppError(
                    "speech_model_unavailable",
                    f"The speech recognition model “{name}” could not be loaded. The server needs internet access to download it on first use, or WHISPER_MODEL must point to a local copy.",
                    503,
                    retryable=True,
                ) from e
            _models.clear()  # keep a single model in memory
            _models[name] = model
        return _models[name]


def transcribe(audio: Path, energy: list[float], duration: float, *, engine: str, model: str, language: str | None, api_key: str, resume: dict | None, on_chunk: Callable[[dict], None], progress: Callable[[float], None], cancel: threading.Event) -> dict:
    """Returns {"language", "words": [{w,s,e}], "engine"}."""
    state = resume if resume and resume.get("engine") == engine and resume.get("model") == model else {"engine": engine, "model": model, "done": 0, "words": [], "language": language}
    chunks = plan_chunks(energy, duration)
    for i, (a, b) in enumerate(chunks):
        if i < state["done"]:
            continue
        if cancel.is_set():
            raise Cancelled
        # Whisper hallucinates text over silence, so don't ask it to transcribe any.
        if max(energy[int(a) : int(b) + 1] or [-80]) > -55:
            report = lambda p, i=i: progress((i + p) / len(chunks))  # noqa: E731
            if engine == "openai":
                words, lang = _openai(audio, a, b, state["language"], api_key)
            else:
                words, lang = _local(audio, a, b, model, state["language"], report, cancel)
            state["words"] = state["words"] + words
            state["language"] = state["language"] or lang
        state = {**state, "done": i + 1}
        on_chunk(state)
        progress((i + 1) / len(chunks))
    return {"language": state["language"], "words": _clean(state["words"], duration), "engine": f"{'OpenAI whisper-1' if engine == 'openai' else f'Whisper {Path(model).name}'}"}


def _local(audio, a, b, model_name, language, progress, cancel):
    model = _load(model_name)
    samples = read_wav(audio, a, b).astype(np.float32) / 32768
    segments, info = model.transcribe(samples, language=language, word_timestamps=True, vad_filter=True, beam_size=2, condition_on_previous_text=False)
    words = []
    for seg in segments:
        if cancel.is_set():
            raise Cancelled
        for w in seg.words or []:
            words.append({"w": w.word, "s": w.start + a, "e": w.end + a})
        progress(min(1.0, seg.end / max(1.0, b - a)))
    return _merge(words), info.language


def _merge(words: list[dict]) -> list[dict]:
    """Whisper marks a new word with a leading space; '$40' + ',000' is one word."""
    out: list[dict] = []
    for w in words:
        text = w["w"]
        if not text.strip():
            continue
        if out and not text.startswith(" ") and text[0] in ",.'’%-:/!?" and w["s"] - out[-1]["e"] < 0.5:
            out[-1]["w"] += text.strip()
            out[-1]["e"] = w["e"]
        else:
            out.append({"w": text.strip(), "s": w["s"], "e": w["e"]})
    return out


def _openai(audio, a, b, language, api_key):
    s = get_settings()
    if not api_key:
        raise AppError("openai_not_configured", "Transcription is set to use OpenAI, but no OpenAI API key is configured.", 409)
    # 32 kbps mono keeps a 10-minute chunk around 2.4 MB, far below the 25 MB limit.
    enc = subprocess.run([s.ffmpeg_path, "-v", "error", "-nostdin", "-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", str(audio), "-c:a", "libmp3lame", "-b:a", "32k", "-f", "mp3", "pipe:1"], capture_output=True, timeout=300)
    if enc.returncode:
        raise AppError("audio_encode_failed", "The audio could not be prepared for transcription.", 500, retryable=True)
    data = {"model": "whisper-1", "response_format": "verbose_json", "timestamp_granularities[]": "word"}
    if language:
        data["language"] = language
    from ..ai.providers import raise_for_openai

    for attempt in range(4):
        try:
            r = httpx.post(f"{s.openai_base_url}/audio/transcriptions", headers={"Authorization": f"Bearer {api_key}"}, data=data, files={"file": ("audio.mp3", enc.stdout, "audio/mpeg")}, timeout=300)
        except httpx.TransportError as e:
            if attempt == 3:
                raise AppError("network_error", "Could not reach OpenAI for transcription. Check the server's connection and retry.", 502, retryable=True) from e
            time.sleep(2**attempt)
            continue
        if r.status_code in (429, 500, 502, 503) and attempt < 3 and "insufficient_quota" not in r.text:
            time.sleep(min(30, float(r.headers.get("retry-after", 2**attempt))))
            continue
        break
    raise_for_openai(r)
    body = r.json()
    lang = body.get("language")
    lang = {"english": "en", "hindi": "hi", "urdu": "ur", "punjabi": "pa", "spanish": "es", "french": "fr", "german": "de"}.get(lang, lang if lang and len(lang) <= 3 else None)
    return [{"w": w["word"].strip(), "s": w["start"] + a, "e": w["end"] + a} for w in body.get("words", []) if w["word"].strip()], lang


def _clean(words: list[dict], duration: float) -> list[dict]:
    out, last = [], 0.0
    for w in words:
        s = min(max(w["s"], last), duration)
        e = min(max(w["e"], s + 0.04), duration)
        if e - s < 0.01:
            continue
        out.append({"w": w["w"][:80], "s": round(s, 2), "e": round(e, 2)})
        last = s
    return out


# Whisper sometimes drops full stops but still capitalises the next sentence. "I" and names don't count.
_STARTERS = frozenset("The This That These Those Let He She We They It But And So What Why How When Where Who If You My Our Then There Now Here Because Today Yesterday".split())


def to_segments(words: list[dict]) -> list[dict]:
    """Sentence-like segments built from words: the unit that analysis and the UI work with."""
    out: list[dict] = []
    cur: list[dict] = []

    def flush():
        if cur:
            out.append({"id": len(out), "s": cur[0]["s"], "e": cur[-1]["e"], "text": " ".join(w["w"] for w in cur)})
            cur.clear()

    for w in words:
        if cur:
            gap = w["s"] - cur[-1]["e"]
            ended = cur[-1]["w"].rstrip("\"'”’)")[-1:] in ".?!।…"
            if gap > 1.2 or (ended and (gap > 0.05 or len(cur) >= 3)) or len(cur) >= 45 or (len(cur) >= 4 and w["w"] in _STARTERS):
                flush()
        cur.append(w)
    flush()
    return out
