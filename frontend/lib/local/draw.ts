/** Draws captions, hook title, watermark and progress bar on a frame, laid out as components/editor/stage.tsx shows them. */
import { captionAt, chunkWords, hasDevanagari, lineBreaks, wrapText } from "@/lib/captions";
import type { Style, Word } from "@/lib/types";
import { FONTS } from "./style";

const W = 1080, H = 1920, SAFE = W - 140;
type Ctx = OffscreenCanvasRenderingContext2D;
const scaleOf = (id: string) => FONTS.find((f) => f.id === id)!.scale;
const setFont = (c: Ctx, font: string, px: number) => { c.font = `${px}px "vc-${font}"`; };
/** Baseline of a line box, centred the way CSS does it. */
const baseline = (c: Ctx, top: number, height: number) => { const m = c.measureText("Hg"); return top + (height - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent; };

export const captionFont = (words: Word[], font: string) => (hasDevanagari(words.map((w) => w.w).join(" ")) && !["poppins", "devanagari"].includes(font) ? "devanagari" : font);
export const fontsFor = (words: Word[], s: Style) => [...new Set([captionFont(words, s.captions.font), hasDevanagari(s.hook.text) ? "devanagari" : "montserrat", hasDevanagari(s.watermark.text) ? "devanagari" : "poppins"])];

/** Prepares everything that doesn't change between frames; the result draws the overlay for source time t. */
export function overlay(words: Word[], style: Style, start: number, end: number, width: number, height: number) {
  const k = width / W, cap = style.captions, dur = end - start;
  const visible = words.filter((w) => w.e > start && w.s < end && w.w.trim()).map((w) => ({ ...w, s: Math.max(w.s, start), e: Math.min(w.e, end) }));
  const chunks = cap.enabled ? chunkWords(visible, cap.max_words) : [];
  const font = captionFont(visible, cap.font);

  const caption = (c: Ctx, t: number) => {
    const now = captionAt(chunks, t, end);
    if (!now) return;
    const text = now.words.map((w) => (cap.uppercase ? w.w.trim().toUpperCase() : w.w.trim()));
    setFont(c, font, cap.size);
    const widest = Math.max(...text.map((x) => c.measureText(x).width));
    const size = widest > SAFE ? (cap.size * SAFE) / widest : cap.size;
    setFont(c, font, size);
    const widths = text.map((x) => c.measureText(x).width), space = c.measureText(" ").width;
    const breaks = lineBreaks(widths, space, SAFE);
    const lines: number[][] = [[]];
    text.forEach((_, i) => { lines[lines.length - 1].push(i); if (breaks.has(i)) lines.push([]); });
    const lh = size / scaleOf(font);
    let top = cap.position * H - (lh * lines.length) / 2;
    c.lineJoin = "round"; c.lineWidth = cap.outline * 2; c.strokeStyle = cap.outline_color;
    for (const line of lines) {
      let x = (W - line.reduce((n, i) => n + widths[i], 0) - space * (line.length - 1)) / 2;
      const y = baseline(c, top, lh);
      const pop = cap.animation === "pop" && line.includes(now.index) ? 1 + 0.09 * Math.min(1, Math.max(0, (t - now.words[now.index].s) / 0.07)) : 1;
      const room = ((pop - 1) * (widths[now.index] ?? 0)) / 2; // the neighbours move aside for the enlarged word
      const word = (i: number, at: number, ink: boolean) => {
        if (cap.animation === "reveal" && i > now.index) return;
        const on = i === now.index && (cap.animation === "highlight" || cap.animation === "pop"), grow = on ? pop : 1;
        c.save();
        c.translate(at + widths[i] / 2, top + lh / 2); c.scale(grow, grow);
        if (ink) { c.fillStyle = on ? cap.active_color : now.words[i].k ? cap.keyword_color : cap.color; c.fillText(text[i], -widths[i] / 2, y - top - lh / 2); }
        else c.strokeText(text[i], -widths[i] / 2, y - top - lh / 2);
        c.restore();
      };
      const at: number[] = [];
      for (const i of line) { at.push(x + Math.sign(i - now.index) * room); x += widths[i] + space; }
      // All outlines first, so one word's outline never covers the word before it.
      if (cap.outline) line.forEach((i, n) => word(i, at[n], false));
      line.forEach((i, n) => word(i, at[n], true));
      top += lh;
    }
  };

  const hookOn = style.hook.enabled && !!style.hook.text.trim(), hookEnd = Math.min(style.hook.seconds, dur);
  const hook = (c: Ctx, at: number) => {
    const s = style.hook, f = hasDevanagari(s.text) ? "devanagari" : "montserrat";
    setFont(c, f, s.size);
    const lines = wrapText(s.text, (x) => c.measureText(x).width, SAFE - 60), lh = s.size / scaleOf(f), pad = 18;
    const top = s.position * H - (lh * lines.length) / 2;
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, at / 0.12, (hookEnd - at) / 0.2));
    c.fillStyle = s.background;
    const widths = lines.map((l) => c.measureText(l).width);
    lines.forEach((_, i) => c.fillRect((W - widths[i]) / 2 - pad, top + i * lh - pad, widths[i] + pad * 2, lh + pad * 2));
    c.fillStyle = s.color;
    lines.forEach((l, i) => c.fillText(l, (W - widths[i]) / 2, baseline(c, top + i * lh, lh)));
    c.restore();
  };

  const mark = (c: Ctx) => {
    const s = style.watermark, f = hasDevanagari(s.text) ? "devanagari" : "poppins";
    setFont(c, f, 34);
    const [v, h] = s.corner.split("-"), lh = 34 / scaleOf(f), x = h === "left" ? 70 : W - 70 - c.measureText(s.text).width, y = baseline(c, v === "top" ? 40 : H - 40 - lh, lh);
    c.save();
    c.lineJoin = "round"; c.lineWidth = 4; c.strokeStyle = "#000"; c.fillStyle = "#fff";
    c.globalAlpha = s.opacity * 0.6; c.strokeText(s.text, x, y);
    c.globalAlpha = s.opacity; c.fillText(s.text, x, y);
    c.restore();
  };

  return (c: Ctx, t: number) => {
    const at = t - start;
    c.save();
    c.scale(k, k);
    c.textBaseline = "alphabetic";
    if (style.watermark.enabled && style.watermark.text.trim()) mark(c);
    caption(c, t);
    if (hookOn && at < hookEnd) hook(c, at);
    c.restore();
    if (style.progress_bar.enabled) {
      const h = Math.max(4, Math.round(height * 0.007));
      c.fillStyle = style.progress_bar.color;
      c.fillRect(0, style.progress_bar.position === "top" ? 0 : height - h, width * Math.min(1, at / dur), h);
    }
  };
}
