"""Renders one clip to a finished vertical MP4."""

import hashlib
import json
import logging
import math
import threading
from dataclasses import dataclass
from pathlib import Path

from ..errors import AppError
from . import reframe
from .captions import build_ass
from .ffmpeg import Progress, normalize_filters, probe, run_ffmpeg
from .style import FONT_DIR, ClipStyle

log = logging.getLogger("viralclip.render")
ASPECT = 9 / 16


@dataclass
class RenderSpec:
    source: Path
    proxy: Path | None
    media: dict
    start: float
    end: float
    words: list[dict]
    style: ClipStyle
    music: Path | None = None
    preview: bool = False
    crf: int = 20
    preset: str = "veryfast"
    max_fps: int = 30


def spec_hash(start: float, end: float, words: list[dict], style: dict) -> str:
    """Identifies exactly what a render contains, to tell whether an MP4 is out of date."""
    inside = [[w["w"], round(float(w["s"]), 2), round(float(w["e"]), 2), bool(w.get("k"))] for w in words if w["e"] > start and w["s"] < end]
    norm = ClipStyle.model_validate(style).model_dump()
    return hashlib.sha256(json.dumps([round(float(start), 2), round(float(end), 2), inside, norm], sort_keys=True).encode()).hexdigest()


def crop_geometry(w: int, h: int, zoom: float = 1.0) -> tuple[int, int]:
    """Largest 9:16 window that fits the source, shrunk by zoom. Even numbers, as H.264 needs."""
    cw, ch = (h * ASPECT, h) if w / h > ASPECT else (w, w / ASPECT)
    return max(16, int(cw / zoom) // 2 * 2), max(16, int(ch / zoom) // 2 * 2)


def output_size(crop_h: int, mode: str, media: dict) -> tuple[int, int]:
    """1080x1920 whenever the source has enough detail; 720x1280 for low-resolution footage."""
    detail = max(crop_h, media["width"] * 9 / 16) if mode == "fit" else crop_h
    return (1080, 1920) if detail >= 700 else (720, 1280)


def render(spec: RenderSpec, out: Path, work: Path, progress: Progress, cancel: threading.Event) -> dict:
    dur = spec.end - spec.start
    media, style = spec.media, spec.style
    # normalize_filters rounds the source down to even dimensions.
    sw, sh = media["width"] // 2 * 2, media["height"] // 2 * 2
    cw, ch = crop_geometry(sw, sh, style.layout.zoom)
    out_w, out_h = output_size(ch, style.layout.mode, media)
    if spec.preview:
        out_w, out_h = 406, 720
    fps = min(spec.max_fps, media.get("fps") or 30)

    tracking = None
    if style.layout.mode == "track":
        if cw >= sw - 4:
            tracking = {"method": "center", "path": [[0, 0.5]], "coverage": 0}
        else:
            tracking = reframe.track(spec.proxy or spec.source, spec.start, spec.end, cw / sw, cancel)
    progress(0.12)

    v = [*normalize_filters(media), f"fps={fps:g}"]
    if style.layout.mode == "fit":
        chain = (
            f"[0:v]{','.join(v)},split[a][b];"
            f"[a]scale={out_w}:{out_h}:force_original_aspect_ratio=increase:flags=bilinear,crop={out_w}:{out_h},gblur=sigma={out_w / 36:.0f},eq=brightness=-0.12[bg];"
            f"[b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2[v0]"
        )
    else:
        cy = 0.5 if style.layout.mode == "center" else style.layout.y
        y = int(min(max(cy * sh - ch / 2, 0), sh - ch))
        cx = style.layout.x if style.layout.mode == "manual" else 0.5
        path = tracking["path"] if tracking else [[0, cx]]

        def px(t):
            return int(min(max(reframe.sample(path, t) * sw - cw / 2, 0), sw - cw))

        prefix = ""
        if len(path) > 1:
            cmds, last = [], px(0)
            for i in range(1, math.ceil(dur * fps)):
                x = px(i / fps)
                if x != last:
                    cmds.append(f"{i / fps:.4f} crop@main x {x};")
                    last = x
            if cmds:
                (work / "crop.cmd").write_text("\n".join(cmds) + "\n")
                prefix = f"sendcmd=f={_esc(work / 'crop.cmd')},"
        chain = f"[0:v]{','.join(v)},{prefix}crop@main={cw}:{ch}:{px(0)}:{y},scale={out_w}:{out_h}:flags=lanczos,setsar=1[v0]"

    inputs = ["-ss", f"{spec.start:.3f}", "-t", f"{dur:.3f}", "-i", str(spec.source)]
    label = "v0"
    if style.progress_bar.enabled:
        bar_h = max(4, round(out_h * 0.007))
        by = "0" if style.progress_bar.position == "top" else "H-h"
        chain += f";color=c=0x{style.progress_bar.color[1:]}:s={out_w}x{bar_h}:r={fps:g}:d={dur:.3f}[pb];[{label}][pb]overlay=x='-W+W*t/{dur:.3f}':y={by}:shortest=1:eval=frame[v1]"
        label = "v1"
    ass = work / "overlay.ass"
    ass.write_text(build_ass(spec.words, style, spec.start, spec.end), encoding="utf-8")
    chain += f";[{label}]ass=f={_esc(ass)}:fontsdir={_esc(FONT_DIR)},format=yuv420p[vout]"

    audio_chain, a_inputs = _audio_chain(spec, dur)
    if style.audio.normalize and audio_chain is not None and not spec.preview:
        measured = _measure_loudness(inputs + a_inputs, audio_chain, cancel)
        if measured:
            audio_chain += ";[amix]" + measured + "[aout]"
        else:
            audio_chain += ";[amix]anull[aout]"
    elif audio_chain is not None:
        audio_chain += ";[amix]anull[aout]"
    progress(0.2)

    if audio_chain is None:
        # Several platforms reject videos with no audio track, so add a silent one.
        a_inputs = ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        maps = ["-map", "[vout]", "-map", "1:a"]
        graph = chain
    else:
        maps = ["-map", "[vout]", "-map", "[aout]"]
        graph = chain + ";" + audio_chain

    enc = ["-c:v", "libx264", "-preset", "ultrafast" if spec.preview else spec.preset, "-crf", str(30 if spec.preview else spec.crf), "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", str(round(fps * 2)), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
    if not spec.preview:
        enc += ["-maxrate", "12M", "-bufsize", "24M"]
    args = [*inputs, *a_inputs, "-filter_complex", graph, *maps, *enc, "-c:a", "aac", "-b:a", "96k" if spec.preview else "192k", "-ar", "48000", "-ac", "2", "-t", f"{dur:.3f}", "-movflags", "+faststart", "-map_metadata", "-1", str(out)]
    run_ffmpeg(args, duration=dur, progress=lambda p: progress(0.2 + p * 0.78), cancel=cancel, timeout=max(1200, dur * 60), code="render_failed")

    info = probe(out)
    if not info["has_video"] or not info["has_audio"] or info["width"] != out_w or info["height"] != out_h or abs((info["duration"] or 0) - dur) > 1.0:
        raise AppError("render_invalid", f"The finished file failed verification (expected {out_w}x{out_h}, {dur:.1f}s; got {info.get('width')}x{info.get('height')}, {info['duration']}s).", 500, retryable=True)
    progress(1.0)
    return {
        "width": out_w, "height": out_h, "duration": round(info["duration"], 2), "fps": info["fps"], "size": out.stat().st_size,
        "source_detail": f"{cw}x{ch}", "upscaled": style.layout.mode != "fit" and ch < out_h * 0.95, "tracking": tracking,
    }  # fmt: skip


def _audio_chain(spec: RenderSpec, dur: float) -> tuple[str | None, list[str]]:
    base = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
    a = spec.style.audio
    has_voice = spec.media.get("has_audio")
    if not spec.music:
        # apad covers sources whose audio track ends before the video does.
        return (f"[0:a:0]{base},apad,atrim=0:{dur:.3f}[amix]", []) if has_voice else (None, [])
    music_in = ["-stream_loop", "-1", "-t", f"{dur:.3f}", "-i", str(spec.music)]
    fade = f"afade=t=out:st={max(0, dur - 1.5):.3f}:d=1.5"
    if not has_voice:
        return f"[1:a:0]{base},volume={a.music_volume:.3f},{fade},apad,atrim=0:{dur:.3f}[amix]", music_in
    if a.duck:
        g = f"[0:a:0]{base},apad,atrim=0:{dur:.3f},asplit[vo][key];[1:a:0]{base},volume={a.music_volume:.3f},{fade}[mu];[mu][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[duck];[vo][duck]amix=inputs=2:duration=first:normalize=0[amix]"
    else:
        g = f"[0:a:0]{base},apad,atrim=0:{dur:.3f}[vo];[1:a:0]{base},volume={a.music_volume:.3f},{fade}[mu];[vo][mu]amix=inputs=2:duration=first:normalize=0[amix]"
    return g, music_in


def _measure_loudness(inputs: list[str], chain: str, cancel) -> str | None:
    """First pass of two-pass EBU R128 normalisation to -14 LUFS, the level social platforms use."""
    target = "loudnorm=I=-14:TP=-1.5:LRA=11"
    err = run_ffmpeg([*inputs, "-filter_complex", f"{chain};[amix]{target}:print_format=json[o]", "-map", "[o]", "-f", "null", "-"], cancel=cancel, timeout=900)
    try:
        m = json.loads(err[err.rindex("{") : err.rindex("}") + 1])
        if float(m["input_i"]) < -60:  # silence: boosting it would only amplify hiss
            return None
        return f"{target}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true,aresample=48000"
    except (ValueError, KeyError):
        return None


def _esc(p: Path) -> str:
    """Escape a path for use as an option value inside a filter graph."""
    s = str(p).replace("\\", "/").replace("'", "\\'").replace(":", "\\:")
    return "'" + s + "'"
