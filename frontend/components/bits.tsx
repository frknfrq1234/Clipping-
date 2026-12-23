"use client";
import { RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { clipUrl, projectUrl } from "@/lib/edition";
import { ago, clock, plural } from "@/lib/format";
import type { Clip, Job, Project } from "@/lib/types";
import { Badge, Button, IconButton, ProgressBar, cx, useFeedback } from "./ui";

export function Logo({ className }: { className?: string }) {
  // A tall frame cut out of a wide one: what the product does.
  return (
    <svg viewBox="0 0 32 32" className={cx("size-8", className)} aria-hidden>
      <rect x="1.5" y="7" width="29" height="18" rx="4" fill="none" stroke="currentColor" strokeWidth="2" opacity=".35" />
      <rect x="10" y="2" width="13" height="28" rx="4" fill="var(--accent)" />
      <path d="M14.2 12v8l6-4z" fill="#fff" />
    </svg>
  );
}

const paths: Record<string, string> = {
  youtube: "M22 8.2a3 3 0 0 0-2.1-2.1C18 5.6 12 5.6 12 5.6s-6 0-7.9.5A3 3 0 0 0 2 8.2 31 31 0 0 0 1.6 12c0 1.3.1 2.6.4 3.8a3 3 0 0 0 2.1 2.1c1.9.5 7.9.5 7.9.5s6 0 7.9-.5a3 3 0 0 0 2.1-2.1c.3-1.2.4-2.5.4-3.8s-.1-2.6-.4-3.8zM9.9 15.1V8.9l5.2 3.1z",
  facebook: "M13.6 21v-8h2.7l.4-3.2h-3.1V7.8c0-.9.3-1.5 1.6-1.5h1.6V3.5c-.3 0-1.2-.1-2.4-.1-2.4 0-4 1.5-4 4.1v2.3H7.7V13h2.7v8z",
  tiktok: "M16.5 3c.3 2.1 1.5 3.4 3.5 3.6v2.9c-1.3.1-2.5-.3-3.6-1v6.1c0 4.1-3 6.4-6 6.4-3.3 0-5.9-2.6-5.9-5.8 0-3.5 3-6.2 6.7-5.7v3.1c-1.9-.4-3.6.8-3.6 2.6 0 1.5 1.2 2.7 2.7 2.7 1.7 0 2.9-1.2 2.9-3.1V3z",
};
export function ServiceIcon({ service, className }: { service: string; className?: string }) {
  const c = cx("size-5 shrink-0", className);
  if (service === "instagram")
    return <svg viewBox="0 0 24 24" className={c} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.3" cy="6.7" r=".6" fill="currentColor" /></svg>;
  return paths[service] ? <svg viewBox="0 0 24 24" className={c} fill="currentColor" aria-hidden><path d={paths[service]} /></svg> : <span className={cx("grid place-items-center text-xs uppercase", c)} aria-hidden>{service[0]}</span>;
}
export const serviceName = (s: string) => ({ youtube: "YouTube", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", linkedin: "LinkedIn" })[s] ?? s;

const projectState: Record<Project["status"], [Parameters<typeof Badge>[0]["tone"], string]> = { awaiting_source: ["warn", "Needs the video file"], queued: ["accent", "Waiting"], processing: ["accent", "Processing"], ready: ["good", "Ready"], failed: ["bad", "Failed"], cancelled: ["neutral", "Cancelled"] };
export const ProjectBadge = ({ status }: { status: Project["status"] }) => <Badge tone={projectState[status][0]}>{projectState[status][1]}</Badge>;
const transcriptState: Record<Project["transcript_status"], string> = { pending: "Transcript pending", processing: "Transcribing", ready: "Transcript ready", no_speech: "No speech found", skipped: "Transcript skipped", failed: "Transcript failed" };
export const transcriptLabel = (p: Project) => transcriptState[p.transcript_status];

export function Thumb({ src, className, tall }: { src: string | null; className?: string; tall?: boolean }) {
  const [bad, setBad] = useState<string | null>(null);
  return (
    <div className={cx("relative overflow-hidden rounded-xl bg-raised", tall ? "aspect-[9/16]" : "aspect-video", className)}>
      {src && bad !== src ? <img src={src} alt="" loading="lazy" onError={() => setBad(src)} className="size-full object-cover" /> : <Logo className="absolute inset-0 m-auto size-9 text-faint opacity-50" />}
    </div>
  );
}

export function ProjectCard({ p }: { p: Project }) {
  return (
    <Link href={projectUrl(p.id)} className="card group flex flex-col p-3 transition-colors hover:border-line-strong">
      <div className="relative">
        <Thumb src={p.thumbnail} />
        {p.duration != null && <span className="absolute right-2 bottom-2 rounded-md bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">{clock(p.duration)}</span>}
      </div>
      <div className="flex flex-1 flex-col gap-2 px-1 pt-3 pb-1">
        <p className="line-clamp-2 leading-snug font-medium">{p.title}</p>
        {p.job ? (
          <div className="mt-auto space-y-1.5"><p className="truncate text-sm text-muted">{p.job.stage}</p><ProgressBar value={p.job.progress} label={`Progress of ${p.title}`} /></div>
        ) : (
          <div className="mt-auto flex flex-wrap items-center gap-2 text-sm text-muted"><ProjectBadge status={p.status} /><span>{p.status === "ready" ? plural(p.clip_count ?? 0, "clip") : ago(p.created_at)}</span></div>
        )}
      </div>
    </Link>
  );
}

export function clipState(c: Clip): [Parameters<typeof Badge>[0]["tone"], string] {
  if (c.job) return ["accent", c.job.status === "queued" ? "Waiting" : `Exporting ${Math.round(c.job.progress * 100)}%`];
  if (c.status === "failed") return ["bad", "Export failed"];
  if (c.stale) return ["warn", "Edited since export"];
  if (c.status === "ready") return ["good", "Exported"];
  return ["neutral", "Not exported"];
}

export function JobRow({ job, onChange, basePath = "/jobs", canRetry }: { job: Job; onChange: () => void; basePath?: string; canRetry?: boolean }) {
  const { ok, fail } = useFeedback();
  const [busy, setBusy] = useState(false);
  const act = async (what: "retry" | "cancel") => {
    setBusy(true);
    try {
      await api(`${basePath}/${job.id}/${what}`, { method: "POST" });
      ok(what === "retry" ? "Added to the queue again." : "Cancelling.");
      onChange();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const live = job.status === "queued" || job.status === "running";
  const href = basePath !== "/jobs" ? null : job.clip_id ? clipUrl(job.clip_id) : job.project_id ? projectUrl(job.project_id) : null;
  const tone = ({ succeeded: "good", failed: "bad", cancelled: "neutral", queued: "accent", running: "accent" } as const)[job.status];
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
      <div className="min-w-0 flex-1 basis-52">
        <p className="truncate font-medium">{href ? <Link href={href} className="hover:underline">{job.title || job.label}</Link> : job.title || job.label}</p>
        <p className="text-sm text-muted">{job.label} · {ago(job.created_at)}{job.user ? ` · ${job.user}` : ""}</p>
        {job.status === "failed" && job.error_message && <p className="mt-1 text-sm break-words text-bad">{job.error_message}</p>}
        {live && <div className="mt-2 max-w-md space-y-1"><ProgressBar value={job.progress} label={job.label} /><p className="text-sm text-muted">{job.stage}</p></div>}
      </div>
      <Badge tone={tone}>{{ succeeded: "Done", failed: "Failed", cancelled: "Cancelled", queued: "Waiting", running: `${Math.round(job.progress * 100)}%` }[job.status]}</Badge>
      {live && <IconButton label="Cancel this job" disabled={busy || job.cancel_requested} onClick={() => act("cancel")}><X className="size-4" /></IconButton>}
      {(canRetry ?? job.can_retry) && <Button size="sm" busy={busy} onClick={() => act("retry")}><RotateCcw className="size-4" aria-hidden />Retry</Button>}
    </li>
  );
}
