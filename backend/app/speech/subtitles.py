"""Reading and writing SRT/WebVTT."""

import html
import re

from ..errors import AppError

_TIME = re.compile(r"(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})")


def _sec(h, m, s, ms):
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000


def parse(raw: bytes, duration: float) -> list[dict]:
    """Cues become words; time inside a cue is shared out by word length."""
    for enc in ("utf-8-sig", "utf-16", "cp1252"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeError:
            continue
    words: list[dict] = []
    for block in re.split(r"\r?\n\s*\r?\n", text):
        m = _TIME.search(block)
        if not m:
            continue
        a, b = _sec(*m.groups()[:4]), _sec(*m.groups()[4:])
        body = html.unescape(re.sub(r"<[^>]+>|\{\\[^}]*\}", "", block[m.end() :]))
        # VTT puts cue settings such as "align:start" on the timing line.
        body = body.split("\n", 1)[1] if "\n" in body else ""
        toks = body.split()
        if not toks or b <= a or a >= duration:
            continue
        b = min(b, duration)
        total = sum(len(t) + 1 for t in toks)
        t = a
        for tok in toks:
            d = (b - a) * (len(tok) + 1) / total
            words.append({"w": tok[:80], "s": round(t, 2), "e": round(t + d, 2)})
            t += d
    if not words:
        raise AppError("bad_subtitles", "No timed captions were found in this file, or none fall inside the video. Upload an SRT or VTT file.", 422)
    words.sort(key=lambda w: w["s"])
    return words


def to_srt(words: list[dict], start: float, end: float) -> str:
    from ..media.style import chunk_words

    def ts(t):
        ms = round(max(0, t) * 1000)
        return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"

    vis = [w for w in words if w["e"] > start and w["s"] < end]
    chunks = chunk_words(vis, 7, max_chars=42)
    return "\n".join(f"{i}\n{ts(c[0]['s'] - start)} --> {ts(min(c[-1]['e'], end) - start)}\n{' '.join(w['w'] for w in c)}\n" for i, c in enumerate(chunks, 1))
