/**
 * The built-in analyser, for the edition that runs in the browser. A port of backend/app/ai/heuristics.py,
 * moments.py and social.py and backend/app/speech; tests/parity.test.ts holds both to the same results.
 */
import { chunkWords } from "@/lib/captions";
import type { Social } from "@/lib/types";
import { DULL, HOOKS, LABEL, LEX, NUMBERS, STOP } from "./lexicon";

export type W = { w: string; s: number; e: number; k?: boolean };
export type Segment = { id: number; s: number; e: number; text: string };
export type Signals = { audio: number[]; motion: number[] };
export type Candidate = { start: number; end: number; score: number; category: string; reason: string; title: string; hook: string };

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const mean = (a: number[]) => sum(a) / a.length;
const r2 = (n: number) => Math.round(n * 100) / 100;
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const LETTER = "[\\p{L}\\p{N}\\u0900-\\u0963\\u0971-\\u097f]";
const TOKEN = new RegExp(`${LETTER}+(?:['’]${LETTER}+)?`, "gu");
export const tokens = (text: string) => text.toLowerCase().match(TOKEN) ?? [];

export function keywords(text: string, n = 6): string[] {
  const count = new Map<string, number>();
  for (const t of tokens(text)) if ([...t].length > 3 && !STOP.has(t) && !/^\d+$/.test(t)) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || [...b[0]].length - [...a[0]].length).slice(0, n).map(([w]) => w);
}

const hits = (rx: RegExp, text: string) => [...new Set([...text.matchAll(rx)].map((m) => m[0].toLowerCase()))].sort();

/** Score 0 to 100, category and reason for a run of consecutive sentences. Every reason is a measured fact. */
export function scoreWindow(segs: Segment[], energy: number[], motion: number[], base: [number, number]): [number, string, string] {
  const text = segs.map((s) => s.text).join(" ");
  const opening = words(text).slice(0, 12).join(" ");
  const n = Math.max(1, tokens(text).length);
  const facts: [number, string, string][] = [];
  const early = HOOKS.exec(opening), later = HOOKS.exec(text);
  if (early) facts.push([17, "hook", `opens with a hook (“${early[0].trim()}”)`]);
  else if (segs[0].text.includes("?")) facts.push([13, "question", "opens with a question"]);
  else if (later) facts.push([6, "hook", `has a hook line further in (“${later[0].trim()}”)`]);
  if (segs.some((a, i) => i + 1 < segs.length && a.text.includes("?") && !segs[i + 1].text.includes("?"))) facts.push([8, "question", "asks a question and answers it"]);
  for (const [cat, rx] of Object.entries(LEX)) {
    const h = hits(rx, text);
    if (h.length) facts.push([Math.min(15, 5 * h.length + (100 * h.length) / n), cat, `${LABEL[cat].toLowerCase()} language (${h.slice(0, 3).join(", ")})`]);
  }
  const nums = [...text.matchAll(NUMBERS)].length;
  if (nums) facts.push([Math.min(9, 3 * nums), "insight", `${nums} concrete number${nums > 1 ? "s" : ""}`]);
  if (segs.length > 1 && segs.some((s) => s.text.includes("!"))) facts.push([4, "surprising", "exclamations"]);

  const a = Math.trunc(segs[0].s), b = Math.trunc(segs[segs.length - 1].e) + 1;
  const [avg, sd] = base;
  const loud = energy.slice(a, b);
  if (loud.length) {
    const z = (mean([...loud].sort((x, y) => x - y).slice(-Math.max(1, Math.floor((b - a) / 3)))) - avg) / sd;
    if (z > 0.6) facts.push([Math.min(12, z * 6), "energy", `voice is ${Math.round(z * sd)} dB above the video's average`]);
  }
  if (motion.slice(a, b).some((m) => m > 0.08)) facts.push([4, "visual", "strong on-screen change"]);
  const dull = hits(DULL, text);
  let score = 30 + sum(facts.map((f) => f[0])) - 14 * dull.length;
  if (["and", "but", "so", "because", "which"].includes(tokens(segs[0].text)[0] ?? "")) score -= 5; // starts mid-thought
  facts.sort((x, y) => y[0] - x[0]);
  let reason = facts.slice(0, 4).map((f) => f[2]).join("; ") || "steady speech with no standout signal";
  if (dull.length) reason += `; marked down for routine talk (“${dull[0]}”)`;
  return [Math.trunc(Math.max(1, Math.min(97, score))), facts.length ? LABEL[facts[0][1]] : "Highlight", upper(reason) + "."];
}

export function find(segments: Segment[], signals: Signals, target: number, duration: number): Candidate[] {
  const { audio: energy, motion } = signals;
  if (!segments.length) return activityOnly(energy, motion, target, duration);
  const voiced = energy.filter((e) => e > -50);
  if (!voiced.length) voiced.push(-30);
  const avg = mean(voiced);
  const base: [number, number] = [avg, Math.max(1.5, Math.sqrt(mean(voiced.map((v) => (v - avg) ** 2))))];
  return segments.map((first, i) => {
    const run: Segment[] = [];
    let best: { rank: number; r: ReturnType<typeof scoreWindow>; k: number } | null = null;
    for (const seg of segments.slice(i)) {
      if (seg.e - first.s > target) break;
      run.push(seg);
      const len = seg.e - first.s;
      if (len >= Math.min(target * 0.45, duration * 0.5)) {
        const r = scoreWindow(run, energy, motion, base);
        const rank = r[0] + (6 * len) / target; // between equal scores, prefer the fuller clip
        if (!best || rank > best.rank) best = { rank, r, k: run.length };
      }
    }
    if (!run.length) run.push(first); // a single sentence longer than the target
    best ??= { rank: 0, r: scoreWindow(run, energy, motion, base), k: run.length };
    const sel = segments.slice(i, i + best.k);
    const [score, category, reason] = best.r;
    return { start: first.s, end: Math.min(sel[sel.length - 1].e, first.s + target), score, category, reason, title: titleFrom(sel), hook: hookFrom(sel) };
  });
}

/** No speech: rank windows by loudness and visual change. */
function activityOnly(energy: number[], motion: number[], target: number, duration: number): Candidate[] {
  const n = Math.trunc(duration), t = Math.trunc(Math.min(target, duration));
  if (n < 1) return [];
  const m = [...motion, ...Array(Math.max(0, n - motion.length)).fill(0)];
  const e = [...energy.map((x) => Math.max(0, (x + 60) / 60)), ...Array(Math.max(0, n - energy.length)).fill(0)];
  const peakM = Math.max(...m) || 1, peakE = Math.max(...e) || 1, sound = e.some(Boolean);
  const out: Candidate[] = [];
  for (let a = 0; a < Math.max(1, n - t + 1); a += Math.max(1, Math.floor(t / 4))) {
    const mv = mean(m.slice(a, a + t)) / peakM, ev = mean(e.slice(a, a + t)) / peakE;
    out.push({ start: a, end: Math.min(duration, a + t), score: Math.trunc(20 + 35 * mv + 25 * ev), category: "Visual action", reason: `No speech here. Picked on activity: movement ${Math.round(mv * 100)}%${sound ? ` and loudness ${Math.round(ev * 100)}%` : ""} of this video's peak.`, title: `Highlight at ${Math.floor(a / 60)}:${String(a % 60).padStart(2, "0")}`, hook: "" });
  }
  return out;
}

export function trim(text: string, limit: number): string {
  text = text.trim().replace(/[.,;:]+$/, "");
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit), at = cut.lastIndexOf(" ");
  return (at < 0 ? cut : cut.slice(0, at)).replace(/[.,;:]+$/, "") + "…";
}
type Line = { text: string; s?: number; e?: number };
const has = (rx: RegExp, t: string) => t.search(rx) >= 0;
function bestLine(segs: Line[]): string {
  const rate = (t: string) => (has(HOOKS, t) ? 3 : 0) + (has(NUMBERS, t) ? 2 : 0) + (t.includes("?") ? 2 : 0) + Object.values(LEX).filter((rx) => has(rx, t)).length - (t.length < 14 ? 3 : 0) - Math.max(0, t.length - 90) / 20;
  return segs.reduce((best, s) => (rate(s.text) > rate(best) ? s.text : best), segs[0].text);
}
/** The part a title should describe: sentences that begin in the first half of the clip. */
function early(segs: Line[]): Line[] {
  if (segs.length < 3 || segs[0].s === undefined) return segs;
  const mid = (segs[0].s + segs[segs.length - 1].e!) / 2;
  return segs.filter((s) => s.s! < mid);
}
export const titleFrom = (segs: Line[]) => trim(bestLine(early(segs)), 80);
export function hookFrom(segs: Line[]): string {
  const first = segs[0].text;
  return trim(first.length >= 12 && (has(HOOKS, first) || first.includes("?")) ? first : bestLine(early(segs)), 60);
}

/** Fit a suggestion to the requested length without cutting a word, preferring sentence ends. */
export function fit<T extends { start: number; end: number }>(m: T, segments: Segment[], ws: W[], target: number, duration: number): T | null {
  let { start, end } = m;
  if (end - start > target + 0.5) {
    const ends = segments.map((s) => s.e).filter((e) => start < e && e <= start + target);
    if (ends.length && ends[ends.length - 1] - start >= target * 0.55) end = ends[ends.length - 1];
    else end = ws.map((w) => w.e).filter((e) => start < e && e <= start + target).at(-1) ?? start + target;
  } else if (end - start < target * 0.55) {
    // Too short: take in following sentences, then earlier ones.
    for (const s of segments) if (s.s >= end - 0.05 && s.e - start <= target && end - start < target * 0.8) end = s.e;
    for (const s of [...segments].reverse()) if (s.e <= start + 0.05 && end - s.s <= target && end - start < target * 0.55) start = s.s;
  }
  // A little air on both sides, without running into neighbouring words.
  let prev = 0, next = duration;
  for (const w of ws) { if (w.e <= start + 0.01) prev = Math.max(prev, w.e); if (w.s >= end - 0.01) next = Math.min(next, w.s); }
  start = Math.max(0, start - Math.min(0.15, Math.max(0, (start - prev) / 2)));
  end = Math.min(duration, end + Math.min(0.35, Math.max(0, (next - end) / 2)));
  if (end - start > target) end = start + target;
  return end - start >= 3 ? { ...m, start: r2(start), end: r2(end) } : null;
}

type Span = { start: number; end: number };
export const overlap = (a: Span, b: Span) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.max(0.1, Math.min(a.end - a.start, b.end - b.start));

/** Best first, skipping overlaps and near-identical content. */
export function select<T extends Span & { score: number }>(cands: T[], segments: Segment[], want: number): T[] {
  const text = (m: Span) => new Set(tokens(segments.filter((s) => s.e > m.start && s.s < m.end).map((s) => s.text).join(" ")).filter((t) => !STOP.has(t)));
  const chosen: T[] = [];
  for (const m of [...cands].sort((a, b) => b.score - a.score)) {
    if (m.score < 35 && chosen.length) break; // better to return fewer clips than to pad with weak ones
    if (chosen.some((c) => overlap(m, c) > 0.12)) continue;
    const t = text(m);
    if (t.size >= 8 && chosen.some((c) => { const u = text(c); const shared = [...t].filter((x) => u.has(x)).length; return shared / Math.max(1, t.size + u.size - shared) > 0.7; })) continue;
    chosen.push(m);
    if (chosen.length >= want) break;
  }
  return chosen;
}
export const detect = (segments: Segment[], ws: W[], signals: Signals, duration: number, target: number, want: number) =>
  select(find(segments, signals, target, duration).map((m) => fit(m, segments, ws, target, duration)).filter((m) => m !== null), segments, want);
export const estimateCount = (duration: number, target: number, cap: number) => Math.max(1, Math.min(cap, Math.floor((duration * 0.5) / target) || 1));

// --- speech ---------------------------------------------------------------------------------------------

/** Whisper marks a new word with a leading space; "$40" and ",000" are one word. */
export function mergeWords(raw: W[]): W[] {
  const out: W[] = [];
  for (const w of raw) {
    if (!w.w.trim()) continue;
    const last = out[out.length - 1];
    if (last && !w.w.startsWith(" ") && ",.'’%-:/!?".includes(w.w[0]) && w.s - last.e < 0.5) { last.w += w.w.trim(); last.e = w.e; }
    else out.push({ w: w.w.trim(), s: w.s, e: w.e });
  }
  return out;
}
export function cleanWords(raw: W[], duration: number): W[] {
  const out: W[] = [];
  let last = 0;
  for (const w of raw) {
    const s = Math.min(Math.max(w.s, last), duration), e = Math.min(Math.max(w.e, s + 0.04), duration);
    if (e - s < 0.01) continue;
    out.push({ w: w.w.slice(0, 80), s: r2(s), e: r2(e) });
    last = s;
  }
  return out;
}
const STARTERS = new Set("The This That These Those Let He She We They It But And So What Why How When Where Who If You My Our Then There Now Here Because Today Yesterday".split(" "));
/** Sentence-like segments built from words: the unit that analysis and the interface work with. */
export function toSegments(ws: W[]): Segment[] {
  const out: Segment[] = [];
  let cur: W[] = [];
  const flush = () => { if (cur.length) out.push({ id: out.length, s: cur[0].s, e: cur[cur.length - 1].e, text: cur.map((w) => w.w).join(" ") }); cur = []; };
  for (const w of ws) {
    if (cur.length) {
      const last = cur[cur.length - 1], gap = w.s - last.e;
      const ended = /[.?!।…]$/.test(last.w.replace(/["'”’)]+$/, ""));
      if (gap > 1.2 || (ended && (gap > 0.05 || cur.length >= 3)) || cur.length >= 45 || (cur.length >= 4 && STARTERS.has(w.w))) flush();
    }
    cur.push(w);
  }
  flush();
  return out;
}

const TIME = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const seconds = (h: string | undefined, m: string, s: string, ms: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, "0")) / 1000;
/** SRT or WebVTT to words; time inside a cue is shared out by word length. */
export function parseSubtitles(text: string, duration: number): W[] {
  const out: W[] = [];
  for (const block of text.replace(/^\ufeff/, "").split(/\r?\n\s*\r?\n/)) {
    const m = TIME.exec(block);
    if (!m) continue;
    const a = seconds(m[1], m[2], m[3], m[4]);
    let b = seconds(m[5], m[6], m[7], m[8]);
    const rest = block.slice(m.index + m[0].length); // cue settings such as "align:start" follow on the same line
    const body = rest.includes("\n") ? rest.slice(rest.indexOf("\n") + 1) : "";
    const toks = words(body.replace(/<[^>]+>|\{\\[^}]*\}/g, "").replace(/&(?:#(\d+)|(\w+));/g, (all, n, name) => (n ? String.fromCodePoint(Number(n)) : ENTITY[name] ?? all)));
    if (!toks.length || b <= a || a >= duration) continue;
    b = Math.min(b, duration);
    const total = sum(toks.map((t) => t.length + 1));
    let t = a;
    for (const tok of toks) { const d = ((b - a) * (tok.length + 1)) / total; out.push({ w: tok.slice(0, 80), s: r2(t), e: r2(t + d) }); t += d; }
  }
  return out.sort((x, y) => x.s - y.s);
}
export function toSrt(ws: W[], start: number, end: number): string {
  const ts = (t: number) => { const ms = Math.round(Math.max(0, t) * 1000), p = (n: number, k = 2) => String(n).padStart(k, "0"); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  return chunkWords(ws.filter((w) => w.e > start && w.s < end), 7, 0.7, 42).map((c, i) => `${i + 1}\n${ts(c[0].s - start)} --> ${ts(Math.min(c[c.length - 1].e, end) - start)}\n${c.map((w) => w.w).join(" ")}\n`).join("\n");
}

// --- clips and copy ---------------------------------------------------------------------------------------

export const wordsBetween = <T extends W>(ws: T[], start: number, end: number) => ws.filter((w) => w.e > start + 0.02 && w.s < end - 0.02);
/** Highlight the few words that carry the clip: numbers, and terms that recur. */
export function markKeywords(ws: W[]) {
  const keys = new Set(keywords(ws.map((w) => w.w).join(" "), 5));
  return ws.map((w) => ({ w: w.w, s: w.s, e: w.e, k: /\d/.test(w.w) || keys.has(tokens(w.w)[0] ?? "") }));
}
export const cleanTags = (tags: string[]) => {
  const seen = new Set<string>();
  return tags.map((t) => t.replace(/[^\p{L}\p{N}_\u0900-\u0963\u0971-\u097f]/gu, "").slice(0, 40)).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 15);
};
/** Extractive copy: only words that are really in the clip. Labelled "built-in" in the interface. */
export function writeCopy(transcript: string, title: string, hook = ""): Social {
  const sents = transcript.split(/(?<=[.?!।])\s+/).map((s) => s.trim()).filter(Boolean);
  const kws = keywords(transcript, 5);
  const segs = sents.length ? sents.map((text) => ({ text })) : [{ text: title }];
  const desc = sents.length ? trim(sents.slice(0, 2).join(" "), 220) : title;
  const tags = [...kws, "shorts"];
  const hash = (l: string[]) => l.map((t) => "#" + t).join(" ");
  const question = sents.find((s) => s.endsWith("?")) ?? "";
  title ||= titleFrom(segs);
  /** Joins the parts that add something: short clips often have one sentence as title, question and description. */
  const lines = (...parts: string[]) => {
    const kept: string[] = [];
    for (const p of parts) if (p && !kept.some((k) => k.toLowerCase().includes(p.toLowerCase().replace(/\.+$/, "")))) kept.push(p);
    return kept.join("\n\n");
  };
  const cut = (s: string, n: number) => s.trim().slice(0, n);
  return {
    title: cut(title, 100), description: cut(desc, 1000), hashtags: cleanTags(tags), hook: cut(hook || hookFrom(segs), 80),
    youtube: cut(`${desc}\n\n${hash(tags.slice(0, 4))}`, 2200).replace(/[<>]/g, ""), instagram: cut(lines(title, question || desc, hash(tags.filter((t) => t !== "shorts")) + " #reels"), 2200),
    facebook: cut(lines(title, question || desc), 2200), tiktok: cut(trim(title, 90) + " " + hash(kws.slice(0, 4)), 2200), source: "builtin",
  };
}
