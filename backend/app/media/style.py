"""Clip styling options and caption layout, shared by the API, the renderer and the AI helpers."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from ..config import ASSETS_DIR

FONT_DIR = ASSETS_DIR / "fonts"
HEX = r"^#[0-9a-fA-F]{6}$"

# id -> (file, name as libass matches it, bold flag, label)
FONTS: dict[str, tuple[str, str, int, str]] = {
    "montserrat": ("Montserrat-ExtraBold.ttf", "Montserrat Thin ExtraBold", 0, "Montserrat"),
    "poppins": ("Poppins-Bold.ttf", "Poppins", -1, "Poppins"),
    "inter": ("Inter-ExtraBold.ttf", "Inter ExtraBold", 0, "Inter"),
    "anton": ("Anton-Regular.ttf", "Anton", 0, "Anton"),
    "bebas": ("BebasNeue-Regular.ttf", "Bebas Neue", 0, "Bebas Neue"),
    "archivo": ("ArchivoBlack-Regular.ttf", "Archivo Black", 0, "Archivo Black"),
    "oswald": ("Oswald-Bold.ttf", "Oswald", -1, "Oswald"),
    "bangers": ("Bangers-Regular.ttf", "Bangers", 0, "Bangers"),
    "devanagari": ("NotoSansDevanagari-Bold.ttf", "Noto Sans Devanagari", -1, "Noto Devanagari"),
}
FontId = Literal["montserrat", "poppins", "inter", "anton", "bebas", "archivo", "oswald", "bangers", "devanagari"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CaptionStyle(_Strict):
    enabled: bool = True
    font: FontId = "montserrat"
    size: int = Field(78, ge=32, le=160)  # px on a 1080-wide canvas
    color: str = Field("#FFFFFF", pattern=HEX)
    active_color: str = Field("#B794FF", pattern=HEX)
    keyword_color: str = Field("#FFD84D", pattern=HEX)
    outline_color: str = Field("#000000", pattern=HEX)
    outline: int = Field(6, ge=0, le=14)
    uppercase: bool = True
    position: float = Field(0.72, ge=0.08, le=0.92)  # vertical centre of the block
    max_words: int = Field(4, ge=1, le=8)
    animation: Literal["none", "highlight", "pop", "reveal"] = "pop"


class HookStyle(_Strict):
    enabled: bool = True
    text: str = Field("", max_length=120)
    seconds: float = Field(3.0, ge=1, le=10)
    position: float = Field(0.16, ge=0.05, le=0.9)
    size: int = Field(64, ge=28, le=130)
    color: str = Field("#111111", pattern=HEX)
    background: str = Field("#FFFFFF", pattern=HEX)


class LayoutStyle(_Strict):
    mode: Literal["track", "center", "manual", "fit"] = "track"
    x: float = Field(0.5, ge=0, le=1)
    y: float = Field(0.5, ge=0, le=1)
    zoom: float = Field(1.0, ge=1, le=2.5)


class ProgressBarStyle(_Strict):
    enabled: bool = False
    color: str = Field("#8B5CF6", pattern=HEX)
    position: Literal["top", "bottom"] = "bottom"


class WatermarkStyle(_Strict):
    enabled: bool = False
    text: str = Field("", max_length=60)
    opacity: float = Field(0.6, ge=0.1, le=1)
    corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"] = "top-right"


class AudioStyle(_Strict):
    normalize: bool = True
    music_id: str | None = Field(None, max_length=32)
    music_volume: float = Field(0.18, ge=0, le=1)
    duck: bool = True


class ClipStyle(_Strict):
    captions: CaptionStyle = Field(default_factory=CaptionStyle)
    hook: HookStyle = Field(default_factory=HookStyle)
    layout: LayoutStyle = Field(default_factory=LayoutStyle)
    progress_bar: ProgressBarStyle = Field(default_factory=ProgressBarStyle)
    watermark: WatermarkStyle = Field(default_factory=WatermarkStyle)
    audio: AudioStyle = Field(default_factory=AudioStyle)


class Word(BaseModel):
    """One caption word, in source-video seconds. k marks a highlighted keyword."""

    model_config = ConfigDict(extra="ignore")
    w: str = Field(max_length=80)
    s: float = Field(ge=0, allow_inf_nan=False)
    e: float = Field(ge=0, allow_inf_nan=False)
    k: bool = False


def chunk_words(words: list[dict], max_words: int, max_gap: float = 0.7, max_chars: int = 24) -> list[list[dict]]:
    """Group words into on-screen captions. Mirrored in frontend/lib/captions.ts."""
    out: list[list[dict]] = []
    cur: list[dict] = []
    for w in words:
        if cur:
            chars = sum(len(x["w"]) + 1 for x in cur) + len(w["w"])
            ended = cur[-1]["w"][-1:] in ".?!।"
            if len(cur) >= max_words or w["s"] - cur[-1]["e"] > max_gap or chars > max_chars or ended:
                out.append(cur)
                cur = []
        cur.append(w)
    if cur:
        out.append(cur)
    return out


def line_breaks(widths: list[float], space: float, limit: float) -> set[int]:
    """Indices after which to break a caption, keeping lines within the limit and balanced. Mirrored in captions.ts."""
    n = len(widths)
    if sum(widths) + space * (n - 1) <= limit:
        return set()
    best = min(range(n - 1), key=lambda i: abs(sum(widths[: i + 1]) - sum(widths[i + 1 :])), default=None)
    if best is not None and max(sum(widths[: best + 1]) + space * best, sum(widths[best + 1 :]) + space * (n - best - 2)) <= limit:
        return {best}
    out, cur = set(), 0.0
    for i, w in enumerate(widths):
        if cur and cur + space + w > limit:
            out.add(i - 1)
            cur = w
        else:
            cur += (space if cur else 0) + w
    return out


def has_devanagari(text: str) -> bool:
    return any("\u0900" <= c <= "\u097f" for c in text)


@lru_cache
def _metrics(font_id: str):
    from fontTools.ttLib import TTFont

    f = TTFont(FONT_DIR / FONTS[font_id][0], lazy=True)
    upm = f["head"].unitsPerEm
    # libass scales so that (winAscent + winDescent) equals the font size.
    os2 = f["OS/2"]
    line = (os2.usWinAscent + os2.usWinDescent) or upm
    hmtx, cmap = f["hmtx"].metrics, f.getBestCmap()
    return {c: hmtx[g][0] / line for c, g in cmap.items()}, upm / line


def text_width(text: str, font_id: str, size: float) -> float:
    adv, em = _metrics(font_id)
    return sum(adv.get(ord(c), em * 0.6) for c in text) * size


def em_scale(font_id: str) -> float:
    """libass sizes fonts by line height, browsers by em. Multiply an ASS size by this to get CSS px."""
    return _metrics(font_id)[1]


def font_path(font_id: str) -> Path:
    return FONT_DIR / FONTS[font_id][0]
