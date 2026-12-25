/** Works through the queue in this browser. One tab does the work; the others watch, and take over if it closes. */
import { BASE } from "@/lib/edition";
import type { Style } from "@/lib/types";
import { cleanWords, detect, toSegments, type W } from "./analyse";
import * as db from "./db";
import { createClip, enqueueRender, prefs, seconds } from "./service";
import { specHash } from "./style";
import { Problem, type Op, type Ops, type Reply, type Request, type SpeechState } from "./wire";

export const MODELS = { fast: "onnx-community/whisper-base_timestamped", accurate: "onnx-community/whisper-small_timestamped" };
const ENGINE_NAME = { fast: "Whisper base, on this device", accurate: "Whisper small, on this device" };
const MAX_ATTEMPTS = 10; // each one is the page being closed or crashing during the same job

class Cancelled extends Error {}
type Watch = { progress?: (value: number, stage?: string) => void; partial?: (s: SpeechState) => void };
const workers: { engine?: Worker; speech?: Worker } = {};
const stop = (which: keyof typeof workers) => { workers[which]?.terminate(); workers[which] = undefined; };

function call<K extends Op>(op: K, input: Ops[K]["in"], signal?: AbortSignal, watch: Watch = {}, transfer: Transferable[] = []): Promise<Ops[K]["out"]> {
  const which = op === "transcribe" ? "speech" : "engine";
  const w = (workers[which] ??= which === "speech" ? new Worker(new URL("./speech.worker.ts", import.meta.url), { type: "module" }) : new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" }));
  return new Promise((ok, no) => {
    const end = () => { w.removeEventListener("message", heard); w.removeEventListener("error", broke); signal?.removeEventListener("abort", cancel); };
    const heard = ({ data }: MessageEvent<Reply>) => {
      if (data.type === "progress") watch.progress?.(data.value, data.stage);
      else if (data.type === "partial") watch.partial?.(data.state);
      else if (data.type === "done") { end(); ok(data.result as Ops[K]["out"]); }
      else if (data.type === "error") { end(); no(new Problem(data.code, data.message)); }
    };
    const broke = (e: ErrorEvent) => { end(); stop(which); console.error(e.message); no(new Problem("worker_lost", "Processing stopped unexpectedly. This device may have run out of memory. Close other tabs and apps, then try again.")); };
    const cancel = () => { end(); stop(which); no(new Cancelled()); };
    if (signal?.aborted) return no(new Cancelled());
    w.addEventListener("message", heard); w.addEventListener("error", broke); signal?.addEventListener("abort", cancel);
    w.postMessage({ op, root: new URL(BASE + "/", location.href).href, ...input } as unknown as Request, transfer);
  });
}
// Checking a file right when it's added uses its own short-lived worker, so it never waits for a running export.
export async function inspect<K extends "probe" | "probeMusic">(op: K, file: Blob): Promise<Ops[K]["out"]> {
  const busy = workers.engine;
  workers.engine = undefined;
  try { return await call(op, { file } as Ops[K]["in"]); } finally { stop("engine"); workers.engine = busy; }
}

type Ctx = { job: db.JobRow; signal: AbortSignal; report: (value: number, stage?: string) => void; span: (lo: number, hi: number) => (v: number, stage?: string) => void };

async function source(pid: string): Promise<Blob> {
  const f = await db.get("files", `projects/${pid}/source`);
  if (!f) throw new Problem("source_missing", "The original video is no longer stored in this browser. Add it again.");
  return f.blob;
}

async function process(ctx: Ctx) {
  const pid = ctx.job.project_id!, t0 = performance.now();
  let p = (await db.change("projects", pid, (r) => { r.status = "processing"; }))!;
  const done = async (step: string, values: Partial<db.ProjectRow> = {}) => { p = (await db.change("projects", pid, (r) => { Object.assign(r, values); r.steps = [...new Set([...r.steps, step])]; r.updated_at = db.now(); })) ?? p; };
  try {
    const file = await source(pid), duration = p.duration!;
    if (!p.steps.includes("transcribe")) {
      if (!p.media!.has_audio) await done("transcribe", { transcript_status: "no_speech", notice: "This video has no audio track, so there are no captions. Clips are chosen from movement." });
      else {
        ctx.report(0.02, "Reading the sound");
        const { pcm, energy } = await call("audio", { file, duration }, ctx.signal, { progress: ctx.span(0.02, 0.18) });
        await db.change("projects", pid, (r) => { r.energy = energy; r.transcript_status = "processing"; });
        p.energy = energy;
        ctx.report(0.2, "Preparing speech recognition");
        const quality = (await prefs()).speech_model, before = await db.get("transcripts", pid);
        const save = (partial: SpeechState | null, rest: Partial<db.TranscriptRow> = {}) => db.put("transcripts", { id: pid, language: null, engine: null, words: [], segments: [], ...rest, partial });
        let saved: Promise<unknown> = Promise.resolve();
        let out: SpeechState;
        try {
          out = await call("transcribe", { pcm, model: MODELS[quality], language: p.options.language, resume: before?.partial ?? null }, ctx.signal, { progress: ctx.span(0.2, 0.88), partial: (s) => { saved = saved.then(() => save(s)); } }, [pcm.buffer]);
        } catch (e) {
          await saved;
          await db.change("projects", pid, (r) => { r.transcript_status = e instanceof Cancelled ? "pending" : "failed"; });
          throw e;
        }
        stop("speech"); // the model holds a lot of memory; exports need it now
        await saved;
        const words: W[] = cleanWords(out.words, duration);
        if (!(await db.get("projects", pid))) return;
        await save(null, { language: out.language, engine: ENGINE_NAME[quality], words, segments: toSegments(words) });
        await done("transcribe", words.length ? { transcript_status: "ready", notice: null } : { transcript_status: "no_speech", notice: "No speech was found in this video, so there are no captions. Clips are chosen from loudness and movement." });
      }
    }
    if (!p.steps.includes("analyse")) {
      ctx.report(0.88, "Finding the strongest moments");
      const t = await db.get("transcripts", pid), words = t?.words ?? [], segments = t?.segments ?? [];
      // With speech the words decide. Movement is only measured when there is nothing to read.
      const motion = segments.length ? [] : await call("motion", { file, duration }, ctx.signal, { progress: ctx.span(0.88, 0.98) });
      const { target_duration, clip_count, auto_create } = p.options;
      const found = detect(segments, words, { audio: p.energy ?? [], motion }, duration, Math.min(target_duration, duration), clip_count).map((m) => ({ ...m, id: db.newId(), provider: "Built-in analyser" }));
      await done("analyse", { moments: found, analysis_provider: "Built-in analyser", analysis_note: null });
      if (auto_create) for (const m of found) {
        const clip = await createClip(p, { start: m.start, end: m.end, moment: m, origin: "ai" }).catch((e) => { if (e?.code === "duplicate_clip") return null; throw e; }); // analysing again can find the same moment
        if (clip) await enqueueRender(clip);
      }
    }
    await db.change("projects", pid, (r) => { r.status = "ready"; r.error_code = r.error_message = null; });
  } finally {
    const secs = (performance.now() - t0) / 1000;
    await db.change("projects", pid, (r) => { r.processing_seconds += secs; });
    await seconds(secs);
  }
}

async function render(ctx: Ctx) {
  const preview = ctx.job.type === "preview", t0 = performance.now();
  const c = await db.get("clips", ctx.job.clip_id!), p = c && (await db.get("projects", c.project_id));
  if (!c || !p) return;
  const style: Style = c.style, id = style.audio.music_id;
  const music = id ? await db.get("files", `music/${id}`) : null;
  if (id && !music) throw new Problem("music_missing", "The background track for this clip was deleted. Choose another one in the editor.");
  const hash = specHash(c.start, c.end, c.words, style);
  ctx.report(0.02, style.layout.mode === "track" ? "Tracking the subject" : "Rendering");
  const source_ = await source(p.id);
  let fast = !preview && (await prefs()).export_quality === "fast";
  const job_ = () => ({ source: source_, media: p.media!, start: c.start, end: c.end, words: c.words, style, music: music?.blob ?? null, preview, fast });
  let r;
  try {
    r = await call("render", job_(), ctx.signal, { progress: ctx.report });
  } catch (e) {
    // A phone that runs out of memory or lacks a 1080p encoder still gets its clip, one size down.
    if (preview || fast || ctx.signal.aborted || !["no_encoder", "worker_lost", "render_invalid", "out_of_memory"].includes((e as Problem).code)) throw e;
    ctx.report(0.02, "This device couldn't do 1080p. Trying 720p instead");
    fast = true;
    r = await call("render", job_(), ctx.signal, { progress: ctx.report });
  }
  if (!(await db.get("clips", c.id))) return; // deleted while rendering
  const base = `projects/${p.id}/clips/${c.id}/`;
  await db.saveFile(base + (preview ? "preview" : "video"), r.video);
  if (!preview) await db.saveFile(base + "thumb", r.thumbnail);
  await db.change("clips", c.id, (row) => {
    if (r.tracking) row.reframe = { ...r.tracking, start: c.start, end: c.end, zoom: style.layout.zoom };
    if (preview) row.preview_hash = hash;
    else Object.assign(row, { rendered_hash: hash, size_bytes: r.video.size, output: { width: r.width, height: r.height, duration: r.duration, fps: r.fps, upscaled: r.upscaled }, status: "ready", error_code: null, error_message: null });
  });
  await seconds((performance.now() - t0) / 1000);
}

/** Reflects how a job ended on the thing it was for. */
export async function settle(job: db.JobRow, code: string, message: string, cancelled: boolean) {
  if (job.type === "process") await db.change("projects", job.project_id!, (r) => { r.status = cancelled ? "cancelled" : "failed"; r.error_code = code; r.error_message = message; });
  if (job.type === "render") await db.change("clips", job.clip_id!, (r) => { r.status = cancelled ? (r.output ? "ready" : "draft") : "failed"; r.error_code = cancelled ? null : code; r.error_message = cancelled ? null : message; });
}

let current: { id: string; abort: AbortController } | null = null;
let wakeUp = () => {};
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("viralclip");
const hear = (m: { cancel?: string }) => { if (m.cancel && current?.id === m.cancel) current.abort.abort(); wakeUp(); };
export const tell = (m: { cancel?: string } = {}) => { hear(m); channel?.postMessage(m); };
export const working = () => !!current;

async function work(job: db.JobRow) {
  const abort = new AbortController();
  current = { id: job.id, abort };
  let last = 0, writing: Promise<unknown> = Promise.resolve();
  const report = (progress: number, stage?: string) => {
    const t = performance.now();
    if (!stage && t - last < 700) return;
    last = t;
    writing = writing.then(() => db.change("jobs", job.id, (r) => { if (r.status !== "running" || r.cancel_requested) return false; r.progress = Math.min(1, Math.max(0, progress)); if (stage) r.stage = stage; })).catch(console.error);
  };
  const span = (lo: number, hi: number) => (v: number, stage?: string) => report(lo + (hi - lo) * v, stage);
  let awake: WakeLockSentinel | null = null;
  try {
    // Phones stop everything when the screen locks, so keep it on while there is work.
    awake = (await navigator.wakeLock?.request("screen").catch(() => null)) ?? null;
    const ctx = { job, signal: abort.signal, report, span };
    if (job.type === "process") await process(ctx); else await render(ctx);
    await writing;
    await db.change("jobs", job.id, (r) => { Object.assign(r, { status: "succeeded", stage: "Done", progress: 1, finished_at: db.now() }); });
  } catch (e) {
    await writing;
    const cancelled = e instanceof Cancelled;
    if (!cancelled) console.error(e);
    const known = e as { code?: unknown; message?: string };
    const code = cancelled ? "cancelled" : typeof known.code === "string" ? known.code : "failed";
    const message = cancelled ? "Cancelled." : typeof known.code === "string" && known.message ? known.message : `Something went wrong (${String(known.message ?? e).slice(0, 160)}). Try again.`;
    await db.change("jobs", job.id, (r) => { Object.assign(r, { status: cancelled ? "cancelled" : "failed", stage: cancelled ? "Cancelled" : "Failed", error_code: code, error_message: cancelled ? null : message, finished_at: db.now() }); });
    await settle(job, code, message, cancelled);
  } finally {
    current = null;
    await awake?.release().catch(() => undefined);
  }
}

async function loop(): Promise<never> {
  // Whoever held the queue before is gone: its unfinished job starts again, from its last saved step.
  for (const j of await db.all("jobs")) if (j.status === "running") {
    const dead = j.cancel_requested || j.attempts >= MAX_ATTEMPTS, message = "The page kept closing during this job. This device may not have enough memory for it.";
    await db.change("jobs", j.id, (r) => { Object.assign(r, dead ? { status: j.cancel_requested ? "cancelled" : "failed", stage: "Stopped", error_code: "worker_lost", error_message: message, finished_at: db.now() } : { status: "queued", stage: "Waiting to continue" }); });
    if (dead) await settle(j, "worker_lost", message, j.cancel_requested);
  }
  for (;;) {
    const job = await db.claim();
    if (job) { await work(job); continue; }
    stop("engine");
    await new Promise<void>((ok) => { wakeUp = ok; setTimeout(ok, 30_000); });
  }
}

let started = false;
export function start() {
  if (started) return;
  started = true;
  if (channel) channel.onmessage = (e) => hear(e.data);
  window.addEventListener("beforeunload", (e) => { if (current) e.preventDefault(); });
  const run = () => loop().catch((e) => { console.error(e); setTimeout(run, 5000); });
  if (navigator.locks) navigator.locks.request("viralclip-queue", run).catch(console.error); else run();
}
