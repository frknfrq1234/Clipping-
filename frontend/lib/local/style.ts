import type { Style, Word } from "@/lib/types";

/** Fonts and defaults, equal to backend/app/media/style.py (tests/parity.test.ts). `scale` turns a line height into CSS pixels. */
export const FONTS = [
  { id: "montserrat", label: "Montserrat", scale: 0.6402 }, { id: "poppins", label: "Poppins", scale: 0.5675 }, { id: "inter", label: "Inter", scale: 0.6992 },
  { id: "anton", label: "Anton", scale: 0.5769 }, { id: "bebas", label: "Bebas Neue", scale: 0.7692 }, { id: "archivo", label: "Archivo Black", scale: 0.7424 },
  { id: "oswald", label: "Oswald", scale: 0.5875 }, { id: "bangers", label: "Bangers", scale: 0.5692 }, { id: "devanagari", label: "Noto Devanagari", scale: 0.5247 },
];
export const defaultStyle = (): Style => ({
  captions: { enabled: true, font: "montserrat", size: 78, color: "#FFFFFF", active_color: "#B794FF", keyword_color: "#FFD84D", outline_color: "#000000", outline: 6, uppercase: true, position: 0.72, max_words: 4, animation: "pop" },
  hook: { enabled: true, text: "", seconds: 3, position: 0.16, size: 64, color: "#111111", background: "#FFFFFF" },
  layout: { mode: "track", x: 0.5, y: 0.5, zoom: 1 },
  progress_bar: { enabled: false, color: "#8B5CF6", position: "bottom" },
  watermark: { enabled: false, text: "", opacity: 0.6, corner: "top-right" },
  audio: { normalize: true, music_id: null, music_volume: 0.18, duck: true },
});

/** Width of an export. 1080p only when the picture really has that much detail, so a 720p source is never upscaled. */
export const exportWidth = (detail: number, fast: boolean) => (fast || detail < 1000 ? 720 : 1080);

/** Identifies exactly what a render contains, to tell whether an MP4 is out of date. */
export function specHash(start: number, end: number, words: Word[], style: Style): string {
  const inside = words.filter((w) => w.e > start && w.s < end).map((w) => [w.w, w.s.toFixed(2), w.e.toFixed(2), !!w.k]);
  const base = defaultStyle();
  const norm = (Object.keys(base) as (keyof Style)[]).map((k) => Object.keys(base[k]).map((f) => (style[k] as Record<string, unknown>)[f]));
  return digest(JSON.stringify([start.toFixed(2), end.toFixed(2), inside, norm]));
}
/** A quick 106-bit fingerprint (cyrb53 with two seeds). For spotting changes, not for security. */
export function digest(s: string): string {
  const half = (seed: number) => {
    let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, "0");
  };
  return half(1) + half(2);
}
