import { BROWSER } from "./edition";
import type { UploadState } from "./types";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public data?: Record<string, unknown>) {
    super(message);
  }
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

type Options = { method?: string; json?: unknown; body?: BodyInit; signal?: AbortSignal };

export async function api<T = unknown>(path: string, { method, json, body, signal }: Options = {}): Promise<T> {
  if (BROWSER) return (await import("./local/backend")).handle<T>(path, { method, json, body });
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      method: method ?? (json !== undefined || body ? "POST" : "GET"),
      headers: json !== undefined ? { "content-type": "application/json" } : undefined,
      body: json !== undefined ? JSON.stringify(json) : body,
      credentials: "same-origin",
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError("offline", navigator.onLine ? `${BROWSER ? "The page lost its own video work" : "The server can't be reached"}. Reloading it usually fixes this.` : "You're offline. Check your connection.", 0);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: { error?: { code: string; message: string; data?: Record<string, unknown> } } | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Not our API: a proxy error page, or nothing is listening behind it.
    throw new ApiError("backend_unavailable", BROWSER ? "This page couldn't load its own files. Reload it, and if that fails clear the site's data and open it again." : "The processing server isn't responding. Try again in a moment.", res.status);
  }
  if (!res.ok) {
    const err = data?.error;
    if (res.status === 401 && err?.code === "not_signed_in" && typeof window !== "undefined" && !/^\/(login|signup|forgot|reset)/.test(location.pathname)) {
      location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search));
    }
    throw new ApiError(err?.code ?? "error", err?.message ?? `The server returned an error (${res.status}).`, res.status, err?.data);
  }
  return data as T;
}
export const fetcher = <T,>(path: string) => api<T>(path);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Enough of the file to recognise it again, so an interrupted upload can continue. */
async function fingerprint(file: File): Promise<string> {
  const slice = 256 * 1024;
  const parts = new Blob([file.slice(0, slice), file.slice(Math.max(0, file.size - slice)), String(file.size)]);
  if (!crypto.subtle) return `${file.size}-${file.lastModified}`; // plain-HTTP development hosts
  const hash = await crypto.subtle.digest("SHA-256", await parts.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A file made from a text reply. The server names it itself; here the name is given. */
export async function saveText(path: string, name: string) {
  const url = URL.createObjectURL(new Blob([await api<string>(path)], { type: "application/x-subrip" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type Progress = { sent: number; total: number; perSecond: number; retrying: boolean };

export async function uploadVideo(file: File, onProgress: (p: Progress) => void, signal: AbortSignal): Promise<string> {
  if (BROWSER) return (await import("./local/backend")).pick(file, await fingerprint(file), onProgress, signal);
  let up = await api<UploadState>("/uploads", { json: { filename: file.name, size: file.size, fingerprint: await fingerprint(file) }, signal });
  const started = performance.now();
  const from = up.received;
  let failures = 0;
  while (up.received < file.size) {
    try {
      const offset = up.received;
      up = await api<UploadState>(`/uploads/${up.id}?offset=${offset}`, { method: "PUT", body: file.slice(offset, offset + up.part_size), signal });
      failures = 0;
      onProgress({ sent: up.received, total: file.size, perSecond: ((up.received - from) / (performance.now() - started)) * 1000, retrying: false });
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof ApiError && e.code === "offset_mismatch") {
        up = { ...up, received: Number(e.data?.received ?? 0) };
        continue;
      }
      const temporary = e instanceof ApiError && (e.status === 0 || e.status >= 500) && e.status !== 507;
      if (!temporary || ++failures > 8) throw e;
      onProgress({ sent: up.received, total: file.size, perSecond: 0, retrying: true });
      await sleep(Math.min(15000, 1000 * 2 ** failures));
      up = await api<UploadState>(`/uploads/${up.id}`, { signal }).catch(() => up);
    }
  }
  return up.id;
}
