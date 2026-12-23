"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, errorText } from "@/lib/api";
import type { FullClip } from "@/lib/types";

const KEYS = ["title", "start", "end", "words", "style", "social"] as const;
type Key = (typeof KEYS)[number];
export type Draft = Pick<FullClip, Key>;
export type SaveState = { state: "saved" | "saving" | "dirty" | "error" | "conflict"; message?: string };
export type Edit = (patch: Partial<Draft>, group?: string) => void;
const pick = (c: FullClip): Draft => ({ title: c.title, start: c.start, end: c.end, words: c.words, style: c.style, social: c.social });

/** The clip being edited: changes apply at once, are saved shortly after, and can be undone. */
export function useDraft(initial: FullClip, onSaved: (c: FullClip) => void) {
  const [draft, setDraft] = useState<Draft>(() => pick(initial));
  const [save, setSave] = useState<SaveState>({ state: "saved" });
  const [depth, setDepth] = useState({ undo: 0, redo: 0 });
  const cur = useRef(draft);
  const version = useRef(initial.version);
  const dirty = useRef(new Set<Key>());
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const past = useRef<Draft[]>([]);
  const future = useRef<Draft[]>([]);
  const last = useRef<{ group?: string; at: number }>({ at: 0 });
  const saved = useRef(onSaved);
  useEffect(() => { saved.current = onSaved; }, [onSaved]);

  const put = useCallback((d: Draft) => { cur.current = d; setDraft(d); }, []);

  const send = useCallback(async (): Promise<boolean> => {
    const keys = new Set(dirty.current);
    if (keys.has("start") || keys.has("end")) { keys.add("start"); keys.add("end"); }
    const sent = cur.current;
    dirty.current.clear();
    setSave({ state: "saving" });
    try {
      const c = await api<FullClip>(`/clips/${initial.id}`, { method: "PATCH", json: { ...Object.fromEntries([...keys].map((k) => [k, sent[k]])), expected_version: version.current } });
      version.current = c.version;
      // Take the server's result, except for what was changed while the request was on its way.
      const next = { ...pick(c), ...Object.fromEntries([...dirty.current].map((k) => [k, cur.current[k]])) } as Draft;
      if (dirty.current.has("words")) {
        // A longer clip gains words from the transcript; keep those too.
        const known = new Set(sent.words.map((w) => `${w.s}-${w.e}`));
        const gained = c.words.filter((w) => !known.has(`${w.s}-${w.e}`));
        next.words = [...cur.current.words, ...gained].sort((a, b) => a.s - b.s);
      }
      put(next);
      saved.current(c);
      setSave({ state: dirty.current.size ? "dirty" : "saved" });
      return true;
    } catch (e) {
      for (const k of keys) dirty.current.add(k);
      setSave({ state: e instanceof ApiError && e.code === "edit_conflict" ? "conflict" : "error", message: errorText(e) });
      return false;
    }
  }, [initial.id, put]);

  /** Saves everything. Calls made while a save is running share it, so two requests never race. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    saving.current ??= (async () => {
      while (dirty.current.size) if (!(await send())) return false;
      return true;
    })().finally(() => { saving.current = null; });
    return saving.current;
  }, [send]);

  const touch = useCallback((keys: Key[]) => {
    for (const k of keys) dirty.current.add(k);
    setSave((s) => (s.state === "saving" || s.state === "conflict" ? s : { state: "dirty" }));
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
    setDepth({ undo: past.current.length, redo: future.current.length });
  }, [flush]);

  const edit = useCallback<Edit>((patch, group) => {
    const now = Date.now();
    // Dragging a slider is one step to undo, not fifty.
    if (!group || last.current.group !== group || now - last.current.at > 1200) past.current = [...past.current.slice(-49), cur.current];
    last.current = { group, at: now };
    future.current = [];
    put({ ...cur.current, ...patch });
    touch(Object.keys(patch) as Key[]);
  }, [put, touch]);

  const step = useCallback((from: typeof past, to: typeof past) => {
    const d = from.current.at(-1);
    if (!d) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, cur.current];
    last.current = { at: 0 };
    const keys = KEYS.filter((k) => d[k] !== cur.current[k]);
    put(d);
    touch(keys);
  }, [put, touch]);

  /** Shows a newer version from the server, unless there are unsaved edits. */
  const adopt = useCallback((c: FullClip, force = false) => {
    if (!force && (dirty.current.size || saving.current || c.version === version.current)) return;
    if (force) dirty.current.clear();
    if (c.version !== version.current) { past.current = [...past.current, cur.current]; future.current = []; setDepth({ undo: past.current.length, redo: 0 }); }
    version.current = c.version;
    put(pick(c));
    setSave({ state: "saved" });
  }, [put]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current.size || saving.current) { flush(); e.preventDefault(); } };
    const hide = () => { if (document.visibilityState === "hidden") flush(); };
    const online = () => { if (dirty.current.size) flush(); };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("beforeunload", warn); window.removeEventListener("online", online); document.removeEventListener("visibilitychange", hide); flush(); };
  }, [flush]);

  return useMemo(() => ({ draft, save, edit, flush, adopt, undo: () => step(past, future), redo: () => step(future, past), canUndo: depth.undo > 0, canRedo: depth.redo > 0 }), [draft, save, edit, flush, adopt, step, depth]);
}
export type DraftApi = ReturnType<typeof useDraft>;
