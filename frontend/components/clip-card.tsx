"use client";
import { Download, Pencil, Play, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { clipUrl, fileName } from "@/lib/edition";
import { clock } from "@/lib/format";
import type { Clip } from "@/lib/types";
import { Thumb, clipState } from "./bits";
import { Badge, IconButton, LinkButton, Modal, ProgressBar, useFeedback } from "./ui";

export function ClipCard({ clip: c, onChange }: { clip: Clip; onChange: () => void }) {
  const { fail, ok, confirm } = useFeedback();
  const [playing, setPlaying] = useState(false);
  const [tone, label] = clipState(c);
  const remove = async () => {
    if (!(await confirm({ title: "Delete this clip?", body: "The clip and its exported file are removed. The original video stays.", action: "Delete clip", danger: true }))) return;
    try { await api(`/clips/${c.id}`, { method: "DELETE" }); ok("Clip deleted."); onChange(); } catch (e) { fail(e); }
  };
  const render = async () => { try { await api(`/clips/${c.id}/render`, { method: "POST" }); onChange(); } catch (e) { fail(e); } };
  return (
    <article className="card flex gap-4 p-3">
      <button type="button" disabled={!c.video} onClick={() => setPlaying(true)} aria-label={`Play ${c.title}`} className="group relative w-24 shrink-0 self-start sm:w-28">
        <Thumb src={c.thumbnail} tall />
        {c.video && <span className="absolute inset-0 grid place-items-center"><span className="grid size-10 place-items-center rounded-full bg-black/60 text-white transition-transform group-hover:scale-110"><Play className="size-4 translate-x-px fill-current" aria-hidden /></span></span>}
      </button>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-2">
          <Link href={clipUrl(c.id)} className="line-clamp-2 leading-snug font-medium hover:underline">{c.title}</Link>
          {c.score != null && <span className="shrink-0 text-lg leading-none font-semibold text-accent-ink tabular-nums" title="Score out of 100">{c.score}<span className="sr-only"> out of 100</span></span>}
        </div>
        <p className="mt-1 text-sm text-muted tabular-nums">{clock(c.start)} to {clock(c.end)}, {Math.round(c.duration)}s{c.project_title && <span className="block truncate">{c.project_title}</span>}</p>
        {c.reason && <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted">{c.reason}</p>}
        {c.status === "failed" && !c.job && <p className="mt-2 text-sm text-bad">{c.error_message}</p>}
        {c.job && <div className="mt-3 space-y-1"><ProgressBar value={c.job.progress} label={`Export of ${c.title}`} /><p className="text-sm text-muted">{c.job.stage}</p></div>}
        <div className="mt-3"><Badge tone={tone}>{label}</Badge></div>
        <div className="mt-auto flex items-center justify-end gap-1.5 pt-3">
          {c.status === "failed" && !c.job && <IconButton label="Try the export again" onClick={render}><RotateCcw className="size-4" /></IconButton>}
          <IconButton label="Delete clip" onClick={remove}><Trash2 className="size-4" /></IconButton>
          <LinkButton href={clipUrl(c.id)} size="sm"><Pencil className="size-3.5" aria-hidden />Edit</LinkButton>
          {c.download && <LinkButton href={c.download} size="sm" variant="primary" download={fileName(c.title, ".mp4")}><Download className="size-3.5" aria-hidden />MP4</LinkButton>}
        </div>
      </div>
      <Modal open={playing} onClose={() => setPlaying(false)} title={c.title}>{c.video && <video src={c.video} controls autoPlay playsInline className="mx-auto max-h-[70dvh] rounded-xl bg-black" />}</Modal>
    </article>
  );
}
