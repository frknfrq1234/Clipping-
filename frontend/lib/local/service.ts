/** Clips, videos and jobs as the interface expects them. Follows backend/app/service.py and backend/app/api/views.py. */
import { ApiError } from "@/lib/api";
import { fileName } from "@/lib/edition";
import type { Clip, FullClip, Job, Moment, Project, Style } from "@/lib/types";
import { estimateCount, markKeywords, titleFrom, trim, wordsBetween, writeCopy } from "./analyse";
import * as db from "./db";
import { defaultStyle, digest, specHash } from "./style";

export const MAX_CLIPS = 20, MIN_CLIP = 3, MAX_CLIP = 180;
export const missing = (what: string) => new ApiError("not_found", `${what} not found. It may have been deleted, or it was made in another browser.`, 404);
export const project = async (id: string) => (await db.get("projects", id)) ?? Promise.reject(missing("Video"));
export const clip = async (id: string) => (await db.get("clips", id)) ?? Promise.reject(missing("Clip"));

/** A phone struggles with 1080p software encoding, so it starts on the quicker size; Settings can change it. */
const phone = () => typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const first: db.Prefs = { id: "prefs", default_duration: 60, speech_model: "fast", export_quality: phone() ? "fast" : "high", seconds: 0 };
export const prefs = async () => ({ ...first, ...(await db.get("prefs", "prefs")) });
export async function savePrefs(edit: Partial<db.Prefs>) { return db.put("prefs", { ...(await prefs()), ...edit }); }
export const seconds = async (n: number) => { await savePrefs({ seconds: (await prefs()).seconds + n }); };

// --- jobs ------------------------------------------------------------------------------------------------------------

const LABEL = { process: "Analyse video", render: "Export clip", preview: "Preview", publish: "Post" };
export function jobView(j: db.JobRow, title: string | null = null): Job {
  return { id: j.id, type: j.type, label: j.label, status: j.status, stage: j.stage, progress: j.progress, attempts: j.attempts, error_code: j.error_code, error_message: j.error_message, cancel_requested: j.cancel_requested, project_id: j.project_id, clip_id: j.clip_id, title, created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at };
}
export const superseded = (j: db.JobRow, all: db.JobRow[]) => all.some((o) => o.key === j.key && o.created_at > j.created_at);
const newJob = (type: "process" | "render" | "preview", project_id: string, clip_id: string | null, priority: number): db.JobRow => ({
  id: db.newId(), key: `${type}:${clip_id ?? project_id}`, type, label: LABEL[type], status: "queued", stage: "Waiting", progress: 0, attempts: 0, priority, error_code: null, error_message: null, cancel_requested: false,
  project_id, clip_id, created_at: db.now(), started_at: null, finished_at: null,
});
export async function enqueueProcess(p: db.ProjectRow, redo = false) {
  await db.change("projects", p.id, (r) => { if (redo) r.steps = r.steps.filter((s) => s !== "analyse"); r.status = "queued"; r.error_code = r.error_message = null; });
  return db.enqueue(newJob("process", p.id, null, 0));
}
export async function enqueueRender(c: db.ClipRow, preview = false) {
  if (!preview) await db.change("clips", c.id, (r) => { r.status = "rendering"; r.error_code = r.error_message = null; });
  return db.enqueue(newJob(preview ? "preview" : "render", c.project_id, c.id, preview ? 10 : 5));
}

// --- clips -----------------------------------------------------------------------------------------------------------

export function checkRange(duration: number, start: number, end: number): [number, number] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > duration + 0.5) throw new ApiError("invalid_range", `The clip must stay inside the video (0 to ${duration.toFixed(1)} seconds).`, 422);
  end = Math.min(end, duration);
  if (end - start < MIN_CLIP) throw new ApiError("invalid_range", `A clip must be at least ${MIN_CLIP} seconds long.`, 422);
  if (end - start > MAX_CLIP + 0.01) throw new ApiError("invalid_range", `A clip can be at most ${MAX_CLIP} seconds long.`, 422);
  return [Math.round(start * 100) / 100, Math.round(end * 100) / 100];
}
export async function createClip(p: db.ProjectRow, o: { start: number; end: number; title?: string; reason?: string | null; origin: string; moment?: Omit<Moment, "used"> }): Promise<db.ClipRow> {
  if (p.duration === null) throw new ApiError("not_processed", "This video hasn't been processed yet.", 409);
  const [start, end] = checkRange(p.duration, o.start, o.end), m = o.moment;
  const twin = (await db.all("clips")).find((c) => c.project_id === p.id && Math.abs(c.start - start) < 0.3 && Math.abs(c.end - end) < 0.3);
  if (twin) throw new ApiError("duplicate_clip", `You already have a clip of this exact section: “${twin.title}”.`, 409, { clip_id: twin.id });
  const words = markKeywords(wordsBetween((await db.get("transcripts", p.id))?.words ?? [], start, end)).map((w) => ({ ...w, k: !!w.k }));
  const text = words.map((w) => w.w).join(" ");
  const at = Math.floor(start);
  const title = (o.title || m?.title || (text && titleFrom(text.split(/(?<=[.?!])\s+/).map((t) => ({ text: t })))) || `Clip at ${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`).slice(0, 200);
  const style = defaultStyle();
  style.hook.text = (m ? m.hook : trim(title, 60)) || "";
  style.hook.enabled = !!style.hook.text;
  const t = db.now();
  return db.put("clips", {
    id: db.newId(), project_id: p.id, moment_id: m?.id ?? null, title, start, end, score: m?.score ?? null, category: m?.category ?? null, reason: m?.reason ?? o.reason ?? null, origin: o.origin, status: "draft", error_code: null, error_message: null,
    words, style, social: writeCopy(text, title, style.hook.text), output: null, rendered_hash: null, preview_hash: null, size_bytes: 0, reframe: null, created_at: t, updated_at: t,
  });
}
export const hashOf = (c: db.ClipRow) => specHash(c.start, c.end, c.words, c.style);
export const versionOf = (c: db.ClipRow) => digest(JSON.stringify([c.title, c.start, c.end, c.words, c.style, c.social]));
export const isStale = (c: db.ClipRow) => !!c.output && c.rendered_hash !== hashOf(c);
const base = (c: db.ClipRow) => `projects/${c.project_id}/clips/${c.id}/`;

export async function clipView(c: db.ClipRow, jobs: db.JobRow[]): Promise<Clip> {
  const live = jobs.find((j) => j.clip_id === c.id && j.type === "render" && db.isLive(j)), video = c.output ? await db.url(base(c) + "video") : null;
  return {
    id: c.id, project_id: c.project_id, title: c.title, start: c.start, end: c.end, duration: Math.round((c.end - c.start) * 100) / 100, score: c.score, category: c.category, reason: c.reason, origin: c.origin,
    // An export can be interrupted by the browser dropping the job; the clip then counts as not exported.
    status: c.status === "rendering" && !live ? (c.output ? "ready" : "draft") : c.status,
    error_code: c.error_code, error_message: c.error_message, stale: isStale(c), output: c.output, size_bytes: c.size_bytes, video, download: video, thumbnail: c.output ? await db.url(base(c) + "thumb") : null,
    social: c.social, job: live ? jobView(live) : null, created_at: c.created_at,
  };
}
export async function fullClip(c: db.ClipRow): Promise<FullClip> {
  const jobs = await db.all("jobs"), p = await project(c.project_id);
  const last = jobs.filter((j) => j.clip_id === c.id && j.type === "preview").sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const source = await db.url(`projects/${p.id}/source`);
  return {
    ...(await clipView(c, jobs)), version: versionOf(c), words: c.words, style: c.style, reframe: c.reframe, preview: c.preview_hash === hashOf(c) ? await db.url(base(c) + "preview") : null, preview_job: last ? jobView(last) : null,
    project: { id: p.id, title: p.title, duration: p.duration!, proxy: source, width: p.media!.width, height: p.media!.height, has_audio: p.media!.has_audio, can_render: !!source },
  };
}
export async function removeClip(c: db.ClipRow) {
  await db.remove("clips", [c.id]);
  await db.removeFilesUnder(base(c));
}
export const clipFile = async (id: string) => { const c = await clip(id), f = await db.get("files", base(c) + "video"); if (!f) throw missing("Export"); return new File([f.blob], fileName(c.title, ".mp4"), { type: "video/mp4" }); };

// --- videos ----------------------------------------------------------------------------------------------------------

export async function projectView(p: db.ProjectRow, clips: db.ClipRow[], jobs: db.JobRow[]): Promise<Project> {
  const live = jobs.find((j) => j.project_id === p.id && j.type === "process" && db.isLive(j)), source = await db.url(`projects/${p.id}/source`);
  return {
    id: p.id, title: p.title, source_type: p.source_type, source_url: p.source_url, author: p.author, status: p.status, transcript_status: p.transcript_status, error_code: p.error_code, error_message: p.error_message, notice: p.notice,
    duration: p.duration, size_bytes: p.size_bytes, has_source: !!source, width: p.media?.width ?? null, height: p.media?.height ?? null, has_audio: p.media?.has_audio ?? null, thumbnail: await db.url(`projects/${p.id}/thumb`), proxy: source,
    options: { ...p.options, provider: null, focus: null, import: false },
    estimated_clips: p.duration ? Math.min(p.options.clip_count, estimateCount(p.duration, Math.min(p.options.target_duration, p.duration), MAX_CLIPS)) : null,
    analysis_provider: p.analysis_provider, analysis_note: p.analysis_note, processing_seconds: p.processing_seconds, clip_count: clips.filter((c) => c.project_id === p.id).length, job: live ? jobView(live) : null, created_at: p.created_at,
  };
}
export function mergeStyle(style: Style): Style {
  const d = defaultStyle();
  return Object.fromEntries((Object.keys(d) as (keyof Style)[]).map((k) => [k, { ...d[k], ...style[k] }])) as Style;
}
