/** Answers the interface's requests in the browser edition: same paths and shapes as the server's REST API, on local data. */
import { ApiError, type Progress } from "@/lib/api";
import { BASE } from "@/lib/edition";
import type { Dashboard, Social, Status, Style, User, VideoPlanRequest, Word } from "@/lib/types";
import { parseYouTubeId, youtubeWatchUrl } from "@/lib/youtube";
import { createBuiltinVideoPlan, normalizeVideoRequest } from "@/lib/video-generator";
import { cleanTags, markKeywords, parseSubtitles, toSegments, toSrt, wordsBetween, writeCopy } from "./analyse";
import * as db from "./db";
import { inspect, settle, start, tell } from "./runner";
import * as S from "./service";
import { FONTS } from "./style";
import type { Media } from "./wire";

const MAX_MINUTES = 120, MAX_MB = 4096;
type Body = Record<string, unknown>;
type Req = { q: URLSearchParams; json: Body; form: FormData | null };
type Handler = (id: string, r: Req) => Promise<unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const whole = (v: unknown, lo: number, hi: number, otherwise: number) => (Number.isFinite(Number(v)) && v !== null && v !== undefined ? Math.round(Math.min(hi, Math.max(lo, Number(v)))) : otherwise);
const newest = <T extends { created_at: string }>(rows: T[]) => rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
const everything = () => Promise.all([db.all("projects"), db.all("clips"), db.all("jobs")] as const);

// --- adding a video ----------------------------------------------------------------------------------------------------

type Picked = { file: File; fingerprint: string; media: Media; thumbnail: Blob };
const picked = new Map<string, Picked>();
/** Checks a chosen file at once, so a video this browser can't handle is reported before anything else happens. */
export async function pick(file: File, fingerprint: string, onProgress: (p: Progress) => void, signal: AbortSignal): Promise<string> {
  const { media, thumbnail } = await inspect("probe", file).catch((e) => { throw e instanceof ApiError ? e : new ApiError(e.code ?? "failed", e.message, 415); });
  signal.throwIfAborted();
  if (media.duration > MAX_MINUTES * 60) throw new ApiError("too_long", `This video is ${Math.round(media.duration / 60)} minutes long. The limit here is ${MAX_MINUTES} minutes.`, 422);
  const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
  if (quota && file.size * 1.1 > quota - (usage ?? 0)) throw new ApiError("quota_exceeded", "This device doesn't have enough free space to keep this video. Free up space, or delete old videos here.", 507);
  const id = db.newId();
  picked.clear();
  picked.set(id, { file, fingerprint, media, thumbnail });
  onProgress({ sent: file.size, total: file.size, perSecond: 0, retrying: false });
  return id;
}
const YOUTUBE_FILE_NOTICE = "The link is saved for reference, but the video itself hasn't been accessed. Attach the original file to make clips. If it's your video, open YouTube Studio → Content → ⋮ → Download, or use Google Takeout.";

async function storePicked(id: string, up: Picked) {
  try {
    await db.saveFile(`projects/${id}/source`, up.file);
    await db.saveFile(`projects/${id}/thumb`, up.thumbnail);
  } catch (e) {
    await db.removeFilesUnder(`projects/${id}/`).catch(() => undefined);
    throw e instanceof ApiError ? e : new ApiError("quota_exceeded", "The video couldn't be stored on this device. Free up space and try again.", 507);
  }
}

function projectOptions(value: Body) {
  const o = (value ?? {}) as Body;
  return { target_duration: whole(o.target_duration, 10, 180, 60), clip_count: whole(o.clip_count, 1, S.MAX_CLIPS, 5), language: (o.language as string) || null, auto_create: o.auto_create !== false };
}

async function addProject({ json: b }: Req) {
  const youtube = b.source === "youtube";
  if (!youtube && b.source !== "upload") throw new ApiError("invalid_source", "Choose a video file or a YouTube link.", 422);
  if (b.rights_confirmed !== true) throw new ApiError("rights", "Confirm that you own this video or have permission to use it.", 422);
  let videoId: string | null = null, sourceUrl: string | null = null;
  if (youtube) {
    const raw = text(b.url, 500);
    if (!raw) throw new ApiError("invalid_url", "Paste a YouTube link.", 422);
    try { videoId = parseYouTubeId(raw); } catch (e) { throw new ApiError("invalid_url", e instanceof Error ? e.message : "That isn't a valid YouTube video link.", 422); }
    sourceUrl = youtubeWatchUrl(videoId);
  }
  const uploadKey = b.upload_id == null ? "" : String(b.upload_id), up = uploadKey ? picked.get(uploadKey) : undefined;
  if (uploadKey && !up) throw new ApiError("upload_missing", "Choose the video again. It was only kept until the page was reloaded.", 410);
  if (!youtube && !up) throw new ApiError("upload_missing", "Upload a video first.", 422);
  const projects = await db.all("projects");
  const twin = !b.allow_duplicate && projects.find((p) => p.status !== "failed" && (youtube ? p.youtube_id === videoId : !!up && p.fingerprint === up.fingerprint));
  if (twin) throw new ApiError("duplicate_project", youtube ? `You already have a project for this video: “${twin.title}”.` : `You already added this file: “${twin.title}”.`, 409, { project_id: twin.id });
  await navigator.storage?.persist?.().catch(() => false); // asks the browser not to clear these videos when space runs low
  const id = db.newId(), t = db.now();
  if (up) await storePicked(id, up);
  const fallbackTitle = up ? up.file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() : youtube ? "YouTube video" : "Untitled video";
  const p = await db.put("projects", {
    id, title: text(b.title, 300) || fallbackTitle || "Untitled video", source_type: youtube ? "youtube" : "upload", source_url: sourceUrl, author: null, youtube_id: videoId, status: up ? "queued" : "awaiting_source", transcript_status: "pending", error_code: null, error_message: null, notice: up ? null : YOUTUBE_FILE_NOTICE,
    duration: up?.media.duration ?? null, size_bytes: up?.file.size ?? 0, fingerprint: up?.fingerprint ?? null, media: up?.media ?? null, energy: null, steps: [], moments: [], analysis_provider: null, analysis_note: null, processing_seconds: 0, created_at: t, updated_at: t,
    options: projectOptions(b.options as Body),
  });
  if (up) {
    picked.delete(uploadKey);
    await S.enqueueProcess(p);
    tell();
  }
  return view(id);
}

async function attachProjectSource(id: string, { json: b }: Req) {
  const p = await S.project(id);
  if (p.source_type !== "youtube") throw new ApiError("invalid_source", "This project doesn't need a YouTube source file.", 409);
  if (await db.get("files", `projects/${id}/source`)) throw new ApiError("already_attached", "This project already has its video file.", 409);
  const up = picked.get(String(b.upload_id));
  if (!up) throw new ApiError("upload_missing", "Choose the video again. It was only kept until the page was reloaded.", 410);
  await storePicked(id, up);
  const updated = await db.change("projects", id, (row) => {
    Object.assign(row, { status: "queued" as const, transcript_status: "pending" as const, error_code: null, error_message: null, notice: null, duration: up.media.duration, size_bytes: up.file.size, fingerprint: up.fingerprint, media: up.media, steps: ["probe", "thumbnail"], updated_at: db.now() });
  });
  if (!updated) throw S.missing("Video");
  picked.delete(String(b.upload_id));
  await S.enqueueProcess(updated);
  tell();
  return view(id);
}
const view = async (id: string) => S.projectView(await S.project(id), await db.all("clips"), await db.all("jobs"));
const busy = async (id: string) => (await db.all("jobs")).some((j) => j.key === `process:${id}` && db.isLive(j));

async function cancel(j: db.JobRow) {
  if (!db.isLive(j)) throw new ApiError("not_running", "This job has already finished.", 409);
  const now = await db.change("jobs", j.id, (r) => { if (r.status === "queued") Object.assign(r, { status: "cancelled", stage: "Cancelled", finished_at: db.now() }); else if (r.status === "running") Object.assign(r, { cancel_requested: true, stage: "Cancelling" }); else return false; });
  if (now?.status === "cancelled") await settle(now, "cancelled", "Cancelled.", true);
  tell({ cancel: j.id });
  return S.jobView(now ?? j);
}
const cancelFor = async (match: (j: db.JobRow) => boolean) => { for (const j of await db.all("jobs")) if (db.isLive(j) && match(j)) await cancel(j).catch(() => undefined); };
const job = async (id: string) => (await db.get("jobs", id)) ?? Promise.reject(S.missing("Job"));
const titles = (j: db.JobRow, ps: db.ProjectRow[], cs: db.ClipRow[]) => cs.find((c) => c.id === j.clip_id)?.title ?? ps.find((p) => p.id === j.project_id)?.title ?? "";

async function patchClip(id: string, { json: b }: Req) {
  const c = await S.clip(id), p = await S.project(c.project_id), spoken = (await db.get("transcripts", c.project_id))?.words ?? [];
  const mid = (b.style as Style | undefined)?.audio?.music_id;
  if (mid && !(await db.get("music", mid))) throw new ApiError("music_missing", "That music track no longer exists.", 404);
  if (Array.isArray(b.words)) for (const w of b.words as Word[]) if (!(w.e > w.s)) throw new ApiError("invalid", `The caption word “${w.w}” ends before it starts.`, 422);
  let clash = false;
  const range = b.start !== undefined || b.end !== undefined ? S.checkRange(p.duration!, Number(b.start ?? c.start), Number(b.end ?? c.end)) : null;
  const saved = await db.change("clips", id, (r) => {
    if (b.expected_version && b.expected_version !== S.versionOf(r)) { clash = true; return false; }
    if (typeof b.title === "string") r.title = text(b.title, 200) || r.title;
    let words = Array.isArray(b.words) ? (b.words as Word[]).filter((w) => w.w.trim()).map((w) => ({ w: w.w.slice(0, 80), s: w.s, e: w.e, k: !!w.k })) : r.words;
    if (range && (range[0] !== r.start || range[1] !== r.end)) {
      // Newly included speech is added from the transcript; edited words are kept.
      const key = (w: { s: number; e: number }) => `${w.s.toFixed(2)}-${w.e.toFixed(2)}`, known = new Set(words.map(key));
      const add = wordsBetween(spoken, ...range).filter((w) => (w.e <= r.start + 0.02 || w.s >= r.end - 0.02) && !known.has(key(w)));
      words = [...words, ...add.map((w) => ({ ...w, k: false }))].sort((x, y) => x.s - y.s);
      [r.start, r.end] = range;
    }
    r.words = words.filter((w) => w.e > r.start && w.s < r.end);
    if (b.style) r.style = S.mergeStyle(b.style as Style);
    if (b.social) { r.social = { ...r.social, ...(b.social as Partial<Social>) }; r.social.hashtags = cleanTags(r.social.hashtags); }
    r.updated_at = db.now();
  });
  if (clash) throw new ApiError("edit_conflict", "This clip was changed somewhere else since you opened it.", 409);
  if (!saved) throw S.missing("Clip");
  return S.fullClip(saved);
}

async function storage(ps: db.ProjectRow[], cs: db.ClipRow[]) {
  const used = [...ps, ...cs, ...(await db.all("music"))].reduce((n, x) => n + x.size_bytes, 0);
  const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {};
  const available = Math.max(0, quota - usage);
  return { used, quota: used + available, available };
}
async function me(): Promise<User> {
  const p = await S.prefs();
  return { id: "this-device", email: "", name: "", role: "user", ai_preference: "builtin", default_duration: p.default_duration, speech_model: p.speech_model, created_at: "" };
}
const status: Status = { version: "browser", first_run: false, registration_enabled: false, email_enabled: false, workers_online: 1, max_upload_mb: MAX_MB, max_duration_minutes: MAX_MINUTES, max_clips: S.MAX_CLIPS, youtube_import: false, mcp: false };

// --- routes --------------------------------------------------------------------------------------------------------------

const routes: Record<string, Handler> = {
  "GET /auth/me": me,
  "PATCH /auth/me": async (_, { json: b }) => {
    await S.savePrefs({ ...(b.default_duration !== undefined && { default_duration: whole(b.default_duration, 10, 180, 60) }), ...((b.speech_model === "fast" || b.speech_model === "accurate") && { speech_model: b.speech_model }) });
    return me();
  },
  "GET /status": async () => status,
  "GET /youtube/preview": async (_, { q }) => {
    const raw = q.get("url") ?? "";
    try {
      const id = parseYouTubeId(raw);
      return { title: "YouTube link", author: "", thumbnail: null, url: youtubeWatchUrl(id), duration: null, can_import: false, hint: "Attach the original file on the next step. YouTube Studio → Content → ⋮ → Download is the safest way to get it." };
    } catch (e) {
      throw new ApiError("invalid_url", e instanceof Error ? e.message : "That isn't a valid YouTube video link.", 422);
    }
  },
  "POST /video/plan": async (_, { json }) => {
    const input = (json ?? {}) as Partial<VideoPlanRequest>;
    if (typeof input.topic !== "string" || input.topic.trim().length < 3) throw new ApiError("invalid_topic", "Describe the business idea in at least 3 characters.", 422);
    return createBuiltinVideoPlan(normalizeVideoRequest(input));
  },
  "GET /fonts": async () => FONTS.map((f) => ({ ...f, url: `${BASE}/fonts/${f.id}.ttf` })),
  "GET /dashboard": async (): Promise<Dashboard> => {
    const [ps, cs, js] = await everything(), old = new Date(Date.now() - 14 * 864e5).toISOString();
    const live = js.filter(db.isLive).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const failed = newest(js.filter((j) => j.status === "failed" && j.finished_at! > old && !S.superseded(j, js)));
    const recent = [...ps].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 6), show = (j: db.JobRow) => S.jobView(j, titles(j, ps, cs)), none = { configured: false, scope: null, status: null };
    return {
      stats: { videos_processed: ps.filter((p) => p.status === "ready").length, projects: ps.length, clips: cs.filter((c) => c.output).length, processing_seconds: (await S.prefs()).seconds, posts_confirmed: 0 },
      storage: await storage(ps, cs), projects: await Promise.all(recent.map((p) => S.projectView(p, cs, js))), active_jobs: live.slice(0, 30).map(show), failed_jobs: failed.slice(0, 10).map(show),
      ai: { openai: none, anthropic: none }, buffer: { connected: false, error: null, channels: [] }, workers_online: 1,
    };
  },

  "POST /projects": (_, r) => addProject(r),
  "POST /projects/:id/source": (id, r) => attachProjectSource(id, r),
  "GET /projects": async (_, { q }) => {
    const [ps, cs, js] = await everything(), find = (q.get("q") ?? "").toLowerCase(), st = q.get("status"), offset = whole(q.get("offset"), 0, 1e9, 0);
    const rows = newest(ps.filter((p) => p.title.toLowerCase().includes(find) && (!st || (st === "active" ? ["queued", "processing"].includes(p.status) : p.status === st))));
    return { total: rows.length, items: await Promise.all(rows.slice(offset, offset + whole(q.get("limit"), 1, 100, 24)).map((p) => S.projectView(p, cs, js))) };
  },
  "GET /projects/:id": async (id) => {
    const p = await S.project(id), [, all, js] = await everything();
    const cs = all.filter((c) => c.project_id === id).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.start - b.start), used = new Set(cs.map((c) => c.moment_id));
    return { ...(await S.projectView(p, all, js)), clips: await Promise.all(cs.map((c) => S.clipView(c, js))), moments: [...p.moments].sort((a, b) => b.score - a.score).map((m) => ({ ...m, used: used.has(m.id) })) };
  },
  "PATCH /projects/:id": async (id, { json }) => { await db.change("projects", id, (r) => { r.title = text(json.title, 300) || r.title; }); return view(id); },
  "DELETE /projects/:id": async (id) => {
    await S.project(id);
    await cancelFor((j) => j.project_id === id);
    const cs = (await db.all("clips")).filter((c) => c.project_id === id), js = (await db.all("jobs")).filter((j) => j.project_id === id && !db.isLive(j));
    await db.remove("clips", cs.map((c) => c.id)); await db.remove("jobs", js.map((j) => j.id)); await db.remove("transcripts", [id]); await db.remove("projects", [id]);
    await db.removeFilesUnder(`projects/${id}/`);
  },
  "POST /projects/:id/process": async (id) => {
    const p = await S.project(id);
    if (p.status === "ready") throw new ApiError("already_done", "This video is already processed. Use “Find more moments” to analyse it again.", 409);
    await S.enqueueProcess(p); tell();
    return view(id);
  },
  "POST /projects/:id/analyse": async (id, { json: b }) => {
    const p = await S.project(id);
    if (await busy(id)) throw new ApiError("busy", "This video is still being processed.", 409);
    await db.change("projects", id, (r) => { r.options = { ...r.options, target_duration: whole(b.target_duration, 10, 180, 60), clip_count: whole(b.clip_count, 1, S.MAX_CLIPS, 5), auto_create: b.auto_create !== false }; });
    await S.enqueueProcess(p, true); tell();
    return view(id);
  },
  "GET /projects/:id/transcript": async (id) => { const p = await S.project(id), t = await db.get("transcripts", id); return { status: p.transcript_status, language: t?.language ?? null, engine: t?.engine ?? null, segments: t?.segments ?? [], words: t?.words ?? [] }; },
  "GET /projects/:id/transcript.srt": async (id) => {
    const p = await S.project(id), t = await db.get("transcripts", id);
    if (!t?.words.length) throw new ApiError("no_transcript", "This video has no transcript yet.", 404);
    return toSrt(t.words, 0, p.duration!);
  },
  "POST /projects/:id/subtitles": async (id, { form }) => {
    const p = await S.project(id), f = form?.get("file");
    if (await busy(id)) throw new ApiError("busy", "Wait until processing finishes, then replace the subtitles.", 409);
    if (!(f instanceof File)) throw new ApiError("invalid", "Choose a subtitle file.", 422);
    if (f.size > 5 * 1024 * 1024) throw new ApiError("too_large", "Subtitle files can be at most 5 MB.", 413);
    const words = parseSubtitles(await f.text(), p.duration!);
    if (!words.length) throw new ApiError("invalid_subtitles", "No subtitles were found in this file. Use an SRT or VTT file made for this video.", 422);
    const segments = toSegments(words);
    await db.put("transcripts", { id, language: (await db.get("transcripts", id))?.language ?? null, engine: "uploaded subtitles", words, segments, partial: null });
    await db.change("projects", id, (r) => { r.transcript_status = "ready"; r.notice = null; r.steps = [...new Set([...r.steps, "transcribe"])]; });
    return { words: words.length, segments: segments.length };
  },
  "POST /projects/:id/clips": async (id, { json: b }) => {
    const p = await S.project(id), moment = b.moment_id ? p.moments.find((m) => m.id === b.moment_id) : undefined;
    if (b.moment_id && !moment) throw new ApiError("not_found", "That suggestion no longer exists.", 404);
    const c = await S.createClip(p, { start: Number(b.start), end: Number(b.end), title: text(b.title, 200), reason: b.reason ? text(b.reason, 1000) : null, origin: moment ? "ai" : "manual", moment });
    if (b.render !== false) { await S.enqueueRender(c); tell(); }
    return S.fullClip(await S.clip(c.id));
  },

  "GET /clips": async (_, { q }) => {
    const [ps, cs, js] = await everything(), st = q.get("status"), offset = whole(q.get("offset"), 0, 1e9, 0);
    const rows = newest(cs.filter((c) => !st || (st === "ready" ? !!c.output : c.status === st))).slice(offset, offset + whole(q.get("limit"), 1, 200, 60));
    return Promise.all(rows.map(async (c) => ({ ...(await S.clipView(c, js)), project_title: ps.find((p) => p.id === c.project_id)?.title })));
  },
  "GET /clips/:id": async (id) => S.fullClip(await S.clip(id)),
  "PATCH /clips/:id": patchClip,
  "DELETE /clips/:id": async (id) => { const c = await S.clip(id); await cancelFor((j) => j.clip_id === id); await S.removeClip(c); },
  "POST /clips/:id/render": async (id) => {
    const c = await S.clip(id);
    if (c.output && !S.isStale(c)) throw new ApiError("up_to_date", "This clip is already exported with these settings.", 409);
    await S.enqueueRender(c); tell();
    return S.fullClip(await S.clip(id));
  },
  "POST /clips/:id/preview": async (id) => { const c = await S.clip(id); if (c.preview_hash !== S.hashOf(c)) { await S.enqueueRender(c, true); tell(); } return S.fullClip(c); },
  "POST /clips/:id/captions/reset": async (id) => {
    const c = await S.clip(id), t = await db.get("transcripts", c.project_id);
    if (!t?.words.length) throw new ApiError("no_transcript", "This video has no transcript to restore captions from.", 409);
    const words = markKeywords(wordsBetween(t.words, c.start, c.end)).map((w) => ({ ...w, k: !!w.k }));
    return S.fullClip((await db.change("clips", id, (r) => { r.words = words; })) ?? c);
  },
  "POST /clips/:id/social": async (id) => {
    const c = await S.clip(id), social = writeCopy(wordsBetween(c.words, c.start, c.end).map((w) => w.w).join(" "), c.title, c.style.hook.text);
    return S.fullClip((await db.change("clips", id, (r) => { r.social = social; })) ?? c);
  },
  "GET /clips/:id/captions.srt": async (id) => { const c = await S.clip(id); return toSrt(c.words, c.start, c.end); },

  "GET /jobs": async (_, { q }) => {
    const [ps, cs, js] = await everything(), st = q.get("status"), offset = whole(q.get("offset"), 0, 1e9, 0);
    const rows = newest(js.filter((j) => j.type !== "preview" && (!st || (st === "active" ? db.isLive(j) : j.status === st))));
    return { total: rows.length, workers_online: 1, items: rows.slice(offset, offset + whole(q.get("limit"), 1, 200, 50)).map((j) => ({ ...S.jobView(j, titles(j, ps, cs)), can_retry: ["failed", "cancelled"].includes(j.status) && !S.superseded(j, js) })) };
  },
  "POST /jobs/:id/cancel": async (id) => cancel(await job(id)),
  "POST /jobs/:id/retry": async (id) => {
    const j = await job(id);
    if (!["failed", "cancelled"].includes(j.status)) throw new ApiError("not_failed", "Only failed or cancelled jobs can be retried.", 409);
    const next = j.type === "process" ? await S.enqueueProcess(await S.project(j.project_id!)) : await S.enqueueRender(await S.clip(j.clip_id!), j.type === "preview");
    tell();
    return S.jobView(next);
  },

  "GET /music": async () => Promise.all(newest(await db.all("music")).map(async (m) => ({ ...m, url: (await db.url(`music/${m.id}`)) ?? "" }))),
  "POST /music": async (_, { form }) => {
    const f = form?.get("file"), note = text(form?.get("license_note"), 500);
    if (!(f instanceof File)) throw new ApiError("invalid", "Choose an audio file.", 422);
    if (note.length < 3) throw new ApiError("invalid", "Note where the music is from and what allows you to use it.", 422);
    if (f.size > 60 * 1024 * 1024) throw new ApiError("too_large", "Music files can be at most 60 MB.", 413);
    const { duration } = await inspect("probeMusic", f).catch((e) => { throw new ApiError(e.code ?? "failed", e.message, 415); }), id = db.newId();
    await db.saveFile(`music/${id}`, f);
    return db.put("music", { id, name: text(form?.get("name"), 200) || f.name, license_note: note, duration, size_bytes: f.size, created_at: db.now() });
  },
  "DELETE /music/:id": async (id) => {
    const used = (await db.all("clips")).filter((c) => c.style.audio.music_id === id);
    if (used.length) throw new ApiError("in_use", `This track is used by ${used.length} clip(s), such as “${used[0].title}”. Remove it there first.`, 409);
    await db.remove("music", [id]); await db.removeFiles([`music/${id}`]);
  },
  "DELETE /everything": async () => { await cancelFor(() => true); await db.wipe(); },
};

export async function handle<T>(path: string, o: { method?: string; json?: unknown; body?: BodyInit }): Promise<T> {
  start();
  const url = new URL(path, "http://local"), method = o.method ?? (o.json !== undefined || o.body ? "POST" : "GET");
  const [, group, id, ...rest] = url.pathname.split("/");
  const exact = `${method} ${url.pathname}`, shape = `${method} /${group}/:id${rest.length ? "/" + rest.join("/") : ""}`;
  const run = Object.hasOwn(routes, exact) ? routes[exact] : Object.hasOwn(routes, shape) ? routes[shape] : null;
  if (!run) throw new ApiError("needs_server", "This feature needs the server version of ViralClip.", 501);
  try {
    return (await run(id ?? "", { q: url.searchParams, json: (o.json ?? {}) as Body, form: o.body instanceof FormData ? o.body : null })) as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    console.error(e);
    throw new ApiError("failed", `Something went wrong in this browser (${(e as Error)?.message ?? e}). Try again.`, 500);
  }
}
