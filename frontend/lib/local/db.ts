/** Everything the browser edition keeps, in this browser's IndexedDB. Nothing is sent anywhere. */
import { ApiError } from "@/lib/api";
import type { Job, Moment, Project, Social, Style, Word } from "@/lib/types";
import type { Segment, W } from "./analyse";
import type { Media, SpeechState } from "./wire";

export type ProjectRow = Omit<Project, "clip_count" | "job" | "thumbnail" | "proxy" | "estimated_clips" | "has_source" | "width" | "height" | "has_audio" | "options"> & {
  updated_at: string; youtube_id: string | null; fingerprint: string | null; media: Media | null; energy: number[] | null; steps: string[]; moments: Omit<Moment, "used">[];
  options: { target_duration: number; clip_count: number; language: string | null; auto_create: boolean };
};
export type ClipRow = {
  id: string; project_id: string; moment_id: string | null; title: string; start: number; end: number; score: number | null; category: string | null; reason: string | null; origin: string;
  status: "draft" | "rendering" | "ready" | "failed"; error_code: string | null; error_message: string | null; words: Word[]; style: Style; social: Social;
  output: { width: number; height: number; duration: number; fps: number; upscaled: boolean } | null; rendered_hash: string | null; preview_hash: string | null; size_bytes: number;
  reframe: { method: string; path: [number, number][]; coverage: number; start: number; end: number; zoom: number } | null; created_at: string; updated_at: string;
};
export type JobRow = Omit<Job, "title" | "can_retry" | "user"> & { key: string; priority: number };
export type MusicRow = { id: string; name: string; license_note: string; duration: number; size_bytes: number; created_at: string };
export type TranscriptRow = { id: string; language: string | null; engine: string | null; words: W[]; segments: Segment[]; partial: SpeechState | null };
export type FileRow = { id: string; blob: Blob };
export type Prefs = { id: "prefs"; default_duration: number; speech_model: "fast" | "accurate"; export_quality: "high" | "fast"; seconds: number };
type Tables = { projects: ProjectRow; clips: ClipRow; jobs: JobRow; music: MusicRow; transcripts: TranscriptRow; files: FileRow; prefs: Prefs };
type Table = keyof Tables;
const TABLES: Table[] = ["projects", "clips", "jobs", "music", "transcripts", "files", "prefs"];

const wait = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let opening: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open("viralclip", 1);
    r.onupgradeneeded = () => TABLES.forEach((t) => r.result.createObjectStore(t, { keyPath: "id" }));
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); opening = null; };
      // Phones clear site data when space runs low or a site goes unused. Ask to keep the clips until the visitor deletes them.
      navigator.storage?.persist?.().catch(() => undefined);
      ok(r.result);
    };
    r.onerror = () => no(r.error);
  }).catch((e) => {
    opening = null;
    console.error(e);
    throw new ApiError("no_storage", "This browser doesn't let the site store files, so videos can't be kept. Leave private browsing, or allow site data for this page.", 500);
  }));
}
async function run<T>(tables: Table[], mode: IDBTransactionMode, work: (t: IDBTransaction) => Promise<T>): Promise<T> {
  const t = (await open()).transaction(tables, mode);
  const done = new Promise<void>((ok, no) => { t.oncomplete = () => ok(); t.onabort = t.onerror = () => no(t.error); });
  try {
    const out = await work(t);
    await done;
    return out;
  } catch (e) {
    done.catch(() => undefined);
    try { t.abort(); } catch { /* already finished */ }
    if ((t.error ?? (e as DOMException))?.name === "QuotaExceededError") throw new ApiError("quota_exceeded", "This device has no room left for the video. Free up space, or delete old videos here.", 507);
    throw e;
  }
}
export const get = <K extends Table>(t: K, id: string) => run([t], "readonly", (x) => wait<Tables[K] | undefined>(x.objectStore(t).get(id)));
export const all = <K extends Table>(t: K) => run([t], "readonly", (x) => wait<Tables[K][]>(x.objectStore(t).getAll()));
export const put = <K extends Table>(t: K, row: Tables[K]) => run([t], "readwrite", (x) => wait(x.objectStore(t).put(row))).then(() => row);
export const remove = (t: Table, ids: string[]) => run([t], "readwrite", async (x) => { for (const id of ids) x.objectStore(t).delete(id); });
/** Read, change and write in one step, so two tabs never overwrite each other. The change may return false to leave the row alone. */
export const change = <K extends Table>(t: K, id: string, edit: (row: Tables[K]) => void | false) =>
  run([t], "readwrite", async (x) => {
    const row = await wait<Tables[K] | undefined>(x.objectStore(t).get(id));
    if (!row || edit(row) === false) return undefined;
    x.objectStore(t).put(row);
    return row;
  });
/** Adds a job unless one for the same thing is already waiting or running. */
export const enqueue = (job: JobRow) =>
  run(["jobs"], "readwrite", async (x) => {
    const live = (await wait<JobRow[]>(x.objectStore("jobs").getAll())).find((j) => j.key === job.key && isLive(j));
    if (live) return live;
    x.objectStore("jobs").put(job);
    return job;
  });
/** Takes the next job, highest priority first. */
export const claim = () =>
  run(["jobs"], "readwrite", async (x) => {
    const next = (await wait<JobRow[]>(x.objectStore("jobs").getAll())).filter((j) => j.status === "queued").sort((a, b) => b.priority - a.priority || a.created_at.localeCompare(b.created_at))[0];
    if (!next) return null;
    Object.assign(next, { status: "running", stage: "Starting", attempts: next.attempts + 1, started_at: now(), error_code: null, error_message: null });
    x.objectStore("jobs").put(next);
    return next;
  });
export const isLive = (j: Pick<JobRow, "status">) => j.status === "queued" || j.status === "running";
export const now = () => new Date().toISOString();
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

// --- files: stored blobs, shown through object URLs that stay the same until the file changes ----------------------

const urls = new Map<string, string>();
export async function url(id: string): Promise<string | null> {
  const known = urls.get(id);
  if (known) return known;
  const f = await get("files", id);
  if (!f) return null;
  const again = urls.get(id); // another caller may have finished first
  if (again) return again;
  const u = URL.createObjectURL(f.blob);
  urls.set(id, u);
  return u;
}
export const saveFile = async (id: string, blob: Blob) => { await put("files", { id, blob }); forget([id]); };
const forget = (ids: string[]) => { for (const id of ids) { const u = urls.get(id); if (u) { urls.delete(id); setTimeout(() => URL.revokeObjectURL(u), 60_000); } } };
export const removeFiles = async (ids: string[]) => { await remove("files", ids); forget(ids); };
export async function removeFilesUnder(prefix: string) {
  const keys = await run(["files"], "readonly", (x) => wait(x.objectStore("files").getAllKeys()));
  await removeFiles((keys as string[]).filter((k) => k.startsWith(prefix)));
}
export const wipe = () => run(TABLES, "readwrite", async (x) => { for (const t of TABLES) x.objectStore(t).clear(); });
