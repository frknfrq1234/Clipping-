"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { captionAt, chunkWords, hasDevanagari, lineBreaks, trackX, wrapText } from "@/lib/captions";
import { fetcher } from "@/lib/api";
import type { Font, FullClip, Style, Word } from "@/lib/types";
import type { Draft } from "./draft";
import { useTime, type Player } from "./player";

const W = 1080, H = 1920, SAFE = W - 140;
let ruler: CanvasRenderingContext2D | null = null;
const measure = (font: string, size: number) => (s: string) => {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = `${size}px "vc-${font}"`;
  return ruler.measureText(s).width;
};

/** Loads the renderer's own font files, so text looks and wraps the same here as in the export. */
export function useFonts() {
  const { data } = useSWR<Font[]>("/fonts", fetcher, { revalidateOnFocus: false, revalidateIfStale: false });
  const [ready, setReady] = useState<Set<string>>(new Set());
  useEffect(() => {
    let live = true;
    for (const f of data ?? []) {
      const face = new FontFace(`vc-${f.id}`, `url(${f.url})`);
      face.load().then((l) => { document.fonts.add(l); if (live) setReady((r) => new Set(r).add(f.id)); }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [data]);
  return { fonts: data, ready };
}

/** Shows the source video through the 9:16 window, with overlays placed as the renderer places them. */
export function Stage({ clip, draft, player: p, musicUrl }: { clip: FullClip; draft: Draft; player: Player; musicUrl: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const [k, setK] = useState(0.3);
  const { fonts, ready } = useFonts();
  const t = useTime(p);
  const { style, start, end } = draft;
  const { video, music } = p;
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setK(e.contentRect.width / W));
    if (box.current) o.observe(box.current);
    return () => o.disconnect();
  }, []);

  const { width: sw, height: sh } = clip.project;
  const { mode, zoom, x, y } = style.layout;
  const wide = sw / sh > 9 / 16;
  const fx = (wide ? (sh * 9) / 16 / sw : 1) / zoom, fy = (wide ? 1 : (sw * 16) / 9 / sh) / zoom;
  const r = clip.reframe;
  const tracked = mode === "track" && r && t >= r.start - 0.05 && t <= r.end + 0.05;
  const cx = mode === "manual" ? x : tracked ? trackX(r, t - r.start) : 0.5;
  const cy = mode === "center" ? 0.5 : y;
  const at = (c: number, f: number) => -(Math.min(Math.max(c - f / 2, 0), 1 - f) / f) * 100;
  const fit = mode === "fit";
  const frame: React.CSSProperties = fit ? { inset: 0, width: "100%", height: "100%", objectFit: "contain" } : { width: `${100 / fx}%`, height: `${100 / fy}%`, left: `${at(cx, fx)}%`, top: `${at(cy, fy)}%`, maxWidth: "none", objectFit: "fill" };

  const paint = () => {
    const v = video.current, c = back.current;
    if (!fit || !v || !c || v.readyState < 2) return;
    const s = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
    c.getContext("2d")!.drawImage(v, (c.width - v.videoWidth * s) / 2, (c.height - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s);
  };
  useEffect(paint);

  const scale = (id: string) => fonts?.find((f) => f.id === id)?.scale ?? 0.8;
  const inside = t >= start - 0.05 && t <= end + 0.05;
  return (
    <div ref={box} className="relative aspect-[9/16] h-full max-w-full overflow-hidden rounded-2xl bg-black select-none">
      {fit && <canvas ref={back} width={54} height={96} className="absolute inset-0 size-full scale-110 blur-lg brightness-75" />}
      {clip.project.proxy ? <video ref={video} src={clip.project.proxy} playsInline preload="auto" onLoadedMetadata={(e) => { e.currentTarget.currentTime = p.clock.t; }} onSeeked={paint} onLoadedData={paint} className="absolute" style={frame} /> : <p className="grid h-full place-items-center p-6 text-center text-sm text-white/70">The preview copy of this video is missing.</p>}
      {musicUrl && <audio ref={music} src={musicUrl} loop preload="auto" onLoadedMetadata={(e) => { e.currentTarget.volume = style.audio.music_volume; }} />}
      {inside && (
        <div className="pointer-events-none absolute inset-0" aria-hidden>
          {style.watermark.enabled && style.watermark.text.trim() && <Mark s={style.watermark} k={k} />}
          <Caption s={style.captions} words={draft.words} start={start} end={end} t={t} k={k} scale={scale} ready={ready} />
          {style.hook.enabled && style.hook.text.trim() && t < start + Math.min(style.hook.seconds, end - start) && <Hook s={style.hook} k={k} scale={scale} ready={ready} />}
          {style.progress_bar.enabled && <div className="absolute left-0" style={{ [style.progress_bar.position]: 0, height: H * 0.007 * k, width: `${Math.min(1, Math.max(0, (t - start) / (end - start))) * 100}%`, background: style.progress_bar.color }} />}
        </div>
      )}
    </div>
  );
}

function Caption({ s, words, start, end, t, k, scale, ready }: { s: Style["captions"]; words: Word[]; start: number; end: number; t: number; k: number; scale: (id: string) => number; ready: Set<string> }) {
  const visible = useMemo(() => words.filter((w) => w.e > start && w.s < end && w.w.trim()).map((w) => ({ ...w, s: Math.max(w.s, start), e: Math.min(w.e, end) })), [words, start, end]);
  const chunks = useMemo(() => chunkWords(visible, s.max_words), [visible, s.max_words]);
  const font = hasDevanagari(visible.map((w) => w.w).join(" ")) && !["poppins", "devanagari"].includes(s.font) ? "devanagari" : s.font;
  const now = s.enabled && ready.has(font) ? captionAt(chunks, t, end) : null;
  if (!now) return null;
  const text = now.words.map((w) => (s.uppercase ? w.w.trim().toUpperCase() : w.w.trim()));
  const m = measure(font, s.size);
  const widest = Math.max(...text.map(m));
  const size = widest > SAFE ? (s.size * SAFE) / widest : s.size;
  const breaks = lineBreaks(text.map((x) => (m(x) * size) / s.size), (m(" ") * size) / s.size, SAFE);
  return (
    <p className="absolute left-1/2 w-max text-center whitespace-pre" style={{ top: `${s.position * 100}%`, transform: "translate(-50%,-50%)", fontFamily: `"vc-${font}"`, fontSize: size * k, lineHeight: 1 / scale(font), color: s.color, WebkitTextStroke: `${s.outline * 2 * k}px ${s.outline_color}`, paintOrder: "stroke fill" }}>
      {text.map((w, i) => {
        const on = i === now.index && (s.animation === "highlight" || s.animation === "pop");
        return <span key={i}><span className={on && s.animation === "pop" ? "animate-pop inline-block" : undefined} style={{ color: on ? s.active_color : now.words[i].k ? s.keyword_color : undefined, visibility: s.animation === "reveal" && i > now.index ? "hidden" : undefined }}>{w}</span>{breaks.has(i) ? <br /> : i < text.length - 1 ? " " : ""}</span>;
      })}
    </p>
  );
}

function Hook({ s, k, scale, ready }: { s: Style["hook"]; k: number; scale: (id: string) => number; ready: Set<string> }) {
  const font = hasDevanagari(s.text) ? "devanagari" : "montserrat";
  if (!ready.has(font)) return null;
  const lines = wrapText(s.text, measure(font, s.size), SAFE - 60);
  return (
    <div className="absolute left-1/2 flex w-max -translate-1/2 flex-col items-center" style={{ top: `${s.position * 100}%`, fontFamily: `"vc-${font}"`, fontSize: s.size * k, lineHeight: 1 / scale(font), color: s.color }}>
      {lines.map((l, i) => <span key={i} className="whitespace-pre" style={{ background: s.background, padding: 18 * k, marginBottom: i < lines.length - 1 ? -36 * k : 0 }}>{l}</span>)}
    </div>
  );
}
function Mark({ s, k }: { s: Style["watermark"]; k: number }) {
  const [v, h] = s.corner.split("-");
  return <span className="absolute" style={{ [v]: 40 * k, [h]: 70 * k, fontFamily: `"vc-${hasDevanagari(s.text) ? "devanagari" : "poppins"}"`, fontSize: 34 * k, color: "#fff", opacity: s.opacity, textShadow: `0 0 ${4 * k}px rgba(0,0,0,.6)` }}>{s.text}</span>;
}
