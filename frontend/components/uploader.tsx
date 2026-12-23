"use client";
import { FileVideo, UploadCloud } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorText, uploadVideo, type Progress } from "@/lib/api";
import { BROWSER } from "@/lib/edition";
import { bytes, span } from "@/lib/format";
import { Button, Notice, ProgressBar, cx } from "./ui";

/** Picks and uploads one video, then hands back the upload ID. Interrupted uploads continue where they stopped. */
export function Uploader({ maxMb, onDone, onFile }: { maxMb: number; onDone: (id: string) => void; onFile?: (f: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [p, setP] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => () => abort.current?.abort(), []);
  const busy = !!file && !finished && !error;
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const start = async (f: File) => {
    abort.current?.abort();
    const ctl = (abort.current = new AbortController());
    setFile(f); setError(""); setFinished(false); setP({ sent: 0, total: f.size, perSecond: 0, retrying: false });
    onFile?.(f);
    if (f.size > maxMb * 1024 * 1024) return setError(`This file is ${bytes(f.size)}. The limit is ${bytes(maxMb * 1024 * 1024)}.`);
    try {
      const id = await uploadVideo(f, setP, ctl.signal);
      setFinished(true);
      onDone(id);
    } catch (e) { if (!ctl.signal.aborted) setError(errorText(e)); }
  };
  const reset = () => { abort.current?.abort(); setFile(null); setP(null); setError(""); setFinished(false); onFile?.(null); if (input.current) input.current.value = ""; };

  return (
    <div>
      <input ref={input} type="file" accept="video/*,.mkv,.avi,.ts,.mts,.flv" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) start(f); }} />
      {!file ? (
        <button type="button" onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) start(f); }}
          className={cx("flex w-full flex-col items-center rounded-2xl border border-dashed px-6 py-12 text-center transition-colors", over ? "border-accent bg-accent-soft" : "border-line-strong hover:border-accent")}>
          <UploadCloud className="mb-3 size-8 text-accent-ink" aria-hidden />
          <span className="font-medium">Choose a video</span>
          <span className="mt-1 text-sm text-muted">{BROWSER ? "MP4, MOV, MKV or WebM" : "MP4, MOV, MKV, WebM or AVI"}, up to {bytes(maxMb * 1024 * 1024)}</span>
        </button>
      ) : (
        <div className="rounded-2xl border border-line bg-raised p-4">
          <div className="flex items-center gap-3"><FileVideo className="size-5 shrink-0 text-accent-ink" aria-hidden /><p className="min-w-0 flex-1 truncate font-medium">{file.name}</p><Button size="sm" variant="ghost" onClick={reset}>{busy ? "Cancel" : "Change"}</Button></div>
          {p && !error && (
            <div className="mt-3 space-y-2">{!BROWSER && <ProgressBar value={finished ? 1 : p.sent / p.total} label="Upload" />}
              <p className="text-sm text-muted tabular-nums" aria-live="polite">{BROWSER ? (finished ? `Ready, ${bytes(file.size)}. It stays on this device.` : "Checking the video…") : finished ? `Uploaded, ${bytes(file.size)}` : p.retrying ? "Connection lost. Trying to continue…" : `${bytes(p.sent)} of ${bytes(p.total)}${p.perSecond > 0 ? `, about ${span((p.total - p.sent) / p.perSecond)} left` : ""}`}</p></div>
          )}
          {error && <div className="mt-3"><Notice tone="bad" action={<Button size="sm" onClick={() => start(file)}>Try again</Button>}>{error}</Notice></div>}
        </div>
      )}
    </div>
  );
}
