"""Builds the ASS overlay: animated captions, hook title and watermark."""

import re

from .style import FONTS, ClipStyle, chunk_words, em_scale, has_devanagari, text_width

W, H = 1080, 1920
SAFE_W = W - 140


def _color(hex_: str, alpha: float = 1.0) -> str:
    r, g, b = hex_[1:3], hex_[3:5], hex_[5:7]
    return f"&H{round((1 - alpha) * 255):02X}{b}{g}{r}".upper()


def _inline(hex_: str) -> str:
    return "&H" + hex_[5:7] + hex_[3:5] + hex_[1:3] + "&"


def _time(t: float) -> str:
    cs = max(0, round(t * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def escape(text: str) -> str:
    """User text must never be able to open an ASS override block or force a line break."""
    text = re.sub(r"[\x00-\x1f\x7f]", " ", text)
    return text.replace("\\", "\u29f5").replace("{", "(").replace("}", ")").strip()


def _ass_size(css_px: float, font: str) -> float:
    return css_px / em_scale(font)


def _wrap(text: str, font: str, size: float, width: float) -> str:
    """Balanced manual wrapping, so that the box background and preview agree on line breaks."""
    lines, cur = [], ""
    for word in text.split():
        trial = f"{cur} {word}".strip()
        if cur and text_width(trial, font, size) > width:
            lines.append(cur)
            cur = word
        else:
            cur = trial
    return "\\N".join([*lines, cur])


def build_ass(words: list[dict], style: ClipStyle, start: float, end: float) -> str:
    """words are in source time; the output is relative to the clip start."""
    dur = end - start
    cap, hook, wm = style.captions, style.hook, style.watermark
    all_text = " ".join(w["w"] for w in words)
    # Most display fonts have no Devanagari glyphs; switch rather than render empty boxes.
    font = cap.font if not has_devanagari(all_text) or cap.font in ("poppins", "devanagari") else "devanagari"
    hook_font = "devanagari" if has_devanagari(hook.text) else "montserrat"

    def style_line(name, fid, size, primary, outline_col, outline, border=1, back="&H00000000", align=5, spacing=0):
        _, fam, bold, _ = FONTS[fid]
        return f"Style: {name},{fam},{size:.1f},{primary},{primary},{outline_col},{back},{bold},0,0,0,100,100,{spacing},0,{border},{outline},0,{align},70,70,40,1"

    size = _ass_size(cap.size, font)
    hook_size = _ass_size(hook.size, hook_font)
    wm_font = "devanagari" if has_devanagari(wm.text) else "poppins"
    corner = {"bottom-left": 1, "bottom-right": 3, "top-left": 7, "top-right": 9}[wm.corner]
    lines = [
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {W}", f"PlayResY: {H}", "WrapStyle: 2", "ScaledBorderAndShadow: yes", "YCbCr Matrix: TV.709", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        style_line("Cap", font, size, _color(cap.color), _color(cap.outline_color), cap.outline),
        style_line("Hook", hook_font, hook_size, _color(hook.color), _color(hook.background), 18, border=3, back=_color(hook.background)),
        style_line("Mark", wm_font, _ass_size(34, wm_font), _color("#FFFFFF", wm.opacity), _color("#000000", wm.opacity * 0.6), 2, align=corner),
        "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]  # fmt: skip

    def event(layer, a, b, name, text):
        if b - a >= 0.01:
            lines.append(f"Dialogue: {layer},{_time(a)},{_time(b)},{name},,0,0,0,,{text}")

    if cap.enabled:
        visible = [{**w, "s": max(w["s"], start) - start, "e": min(w["e"], end) - start} for w in words if w["e"] > start and w["s"] < end and w["w"].strip()]
        chunks = chunk_words(visible, cap.max_words)
        y = round(cap.position * H)
        for ci, chunk in enumerate(chunks):
            texts = [escape(w["w"]) for w in chunk]
            if cap.uppercase:
                texts = [t.upper() for t in texts]
            # Shrink rather than overflow when one word is wider than the frame.
            widest = max(text_width(t, font, size) for t in texts)
            fs = min(size, size * SAFE_W / widest) if widest > SAFE_W else size
            breaks = _breaks(texts, font, fs)
            c_start = chunk[0]["s"]
            nxt = chunks[ci + 1][0]["s"] if ci + 1 < len(chunks) else dur
            # Linger a moment after speech, but never into the next caption.
            c_end = min(chunk[-1]["e"] + 0.25, nxt, dur)
            head = f"{{\\an5\\pos({W // 2},{y})\\fs{fs:.1f}}}"
            for i, _w in enumerate(chunk):
                a = c_start if i == 0 else chunk[i]["s"]
                b = chunk[i + 1]["s"] if i + 1 < len(chunk) else c_end
                parts = []
                for j, (t, src) in enumerate(zip(texts, chunk, strict=True)):
                    tags = f"\\c{_inline(cap.keyword_color)}" if src.get("k") else ""
                    if cap.animation == "reveal" and j > i:
                        tags += "\\alpha&HFF&"
                    if j == i and cap.animation in ("highlight", "pop"):
                        tags = f"\\c{_inline(cap.active_color)}"
                        if cap.animation == "pop":
                            tags += "\\fscx100\\fscy100\\t(0,70,\\fscx109\\fscy109)"
                    piece = f"{{{tags}}}{t}{{\\r\\fs{fs:.1f}}}" if tags else t
                    parts.append(piece + ("\\N" if j in breaks else " " if j < len(texts) - 1 else ""))
                if cap.animation == "none":
                    event(2, c_start, c_end, "Cap", head + "".join(parts))
                    break
                event(2, a, b, "Cap", head + "".join(parts))
    if hook.enabled and hook.text.strip():
        text = _wrap(escape(hook.text), hook_font, hook_size, SAFE_W - 60)
        event(3, 0, min(hook.seconds, dur), "Hook", f"{{\\an5\\pos({W // 2},{round(hook.position * H)})\\fad(120,200)}}{text}")
    if wm.enabled and wm.text.strip():
        event(1, 0, dur, "Mark", escape(wm.text))
    return "\n".join(lines) + "\n"


def _breaks(texts: list[str], font: str, size: float) -> set[int]:
    """Indices after which to break the line, keeping lines within the safe width and balanced."""
    space = text_width(" ", font, size)
    widths = [text_width(t, font, size) for t in texts]
    total = sum(widths) + space * (len(texts) - 1)
    if total <= SAFE_W:
        return set()
    best = min(range(len(texts) - 1), key=lambda i: abs(sum(widths[: i + 1]) - sum(widths[i + 1 :])), default=None)
    if best is not None and max(sum(widths[: best + 1]) + space * best, sum(widths[best + 1 :]) + space * (len(texts) - best - 2)) <= SAFE_W:
        return {best}
    out, cur = set(), 0.0
    for i, w in enumerate(widths):
        if cur and cur + space + w > SAFE_W:
            out.add(i - 1)
            cur = w
        else:
            cur += (space if cur else 0) + w
    return out
