import type { Reframe, Word } from "./types";

/** Mirrors chunk_words() in backend/app/media/style.py. Both are tested against caption_vectors.json. */
export function chunkWords<T extends Pick<Word, "w" | "s" | "e">>(words: T[], maxWords: number, maxGap = 0.7, maxChars = 24): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const chars = cur.reduce((n, x) => n + [...x.w].length + 1, 0) + [...w.w].length;
      const ended = ".?!।".includes(last.w.slice(-1)) && last.w !== "";
      if (cur.length >= maxWords || w.s - last.e > maxGap || chars > maxChars || ended) {
        out.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}

export type Active = { words: Word[]; index: number };

/** The caption on screen at source time t, and which of its words is being spoken. */
export function captionAt(chunks: Word[][], t: number, end: number): Active | null {
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (t < c[0].s) return null;
    const next = chunks[i + 1]?.[0].s ?? end;
    if (t < Math.min(c[c.length - 1].e + 0.25, next, end)) {
      let index = 0;
      for (let j = 1; j < c.length; j++) if (t >= c[j].s) index = j;
      return { words: c, index };
    }
  }
  return null;
}

/** Mirrors sample() in backend/app/media/reframe.py. */
export function trackX(r: Reframe, t: number): number {
  const p = r.path;
  if (t <= p[0][0]) return p[0][1];
  for (let i = 0; i < p.length - 1; i++) {
    const [t0, x0] = p[i], [t1, x1] = p[i + 1];
    if (t0 <= t && t < t1) {
      if (t1 - t0 <= 1.5 / SAMPLE_FPS && Math.abs(x1 - x0) > 0.1) return x0;
      return x0 + ((x1 - x0) * (t - t0)) / (t1 - t0);
    }
  }
  return p[p.length - 1][1];
}
const SAMPLE_FPS = 5;

export const hasDevanagari = (s: string) => /[\u0900-\u097f]/.test(s);

/** Mirrors line_breaks() in backend/app/media/style.py. Both are tested against break_vectors.json. */
export function lineBreaks(widths: number[], space: number, limit: number): Set<number> {
  const n = widths.length;
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  if (sum(widths) + space * (n - 1) <= limit) return new Set();
  let best = -1, gap = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const d = Math.abs(sum(widths.slice(0, i + 1)) - sum(widths.slice(i + 1)));
    if (d < gap) { gap = d; best = i; }
  }
  if (best >= 0 && Math.max(sum(widths.slice(0, best + 1)) + space * best, sum(widths.slice(best + 1)) + space * (n - best - 2)) <= limit) return new Set([best]);
  const out = new Set<number>();
  let cur = 0;
  widths.forEach((w, i) => {
    if (cur && cur + space + w > limit) { out.add(i - 1); cur = w; } else cur += (cur ? space : 0) + w;
  });
  return out;
}

/** Greedy wrapping, as _wrap() in backend/app/media/captions.py does for the hook title. */
export function wrapText(text: string, measure: (s: string) => number, limit: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const trial = cur ? `${cur} ${word}` : word;
    if (cur && measure(trial) > limit) { lines.push(cur); cur = word; } else cur = trial;
  }
  return cur ? [...lines, cur] : lines;
}

/** Gives edited text back its timing: same word count keeps each word's time, otherwise the line's time is shared by length. */
export function retime(old: Word[], text: string): Word[] {
  const parts = text.split(/\s+/).filter(Boolean).map((w) => w.slice(0, 80));
  if (!parts.length || !old.length) return [];
  if (parts.length === old.length) return old.map((o, i) => ({ ...o, w: parts[i] }));
  const from = old[0].s, to = old[old.length - 1].e;
  const total = parts.reduce((n, p) => n + p.length + 1, 0);
  const starred = new Set(old.filter((o) => o.k).map((o) => o.w.toLowerCase()));
  let at = from;
  return parts.map((w) => {
    const s = at;
    at += ((to - from) * (w.length + 1)) / total;
    return { w, s: Math.round(s * 1000) / 1000, e: Math.round(at * 1000) / 1000, k: starred.has(w.toLowerCase()) };
  });
}
