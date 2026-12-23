"use client";
import { ExternalLink, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { clipUrl } from "@/lib/edition";
import { ago, when } from "@/lib/format";
import type { Post } from "@/lib/types";
import { ServiceIcon } from "./bits";
import { Badge, Button, IconButton, LinkButton, ProgressBar, useFeedback } from "./ui";

/** What is really known about a post. "Published" needs Buffer to say so, and for reminders, the user to have confirmed it there. */
export function postState(p: Post): [Parameters<typeof Badge>[0]["tone"], string] {
  if (p.status === "failed") return ["bad", "Not sent"];
  if (p.status === "unknown") return ["warn", "Buffer didn't confirm"];
  if (p.status !== "confirmed") return ["accent", { pending: "Waiting", uploading: "Uploading to Buffer", submitting: "Adding to Buffer" }[p.status]];
  switch (p.buffer_status) {
    case "sent": return p.scheduling_type === "notification" && p.notification !== "markedAsPublished" ? ["warn", "Reminder sent, not published yet"] : ["good", "Published"];
    case "error": return ["bad", "Publishing failed"];
    case "removed": return ["neutral", "Removed from Buffer"];
    case "needs_approval": return ["warn", "Waiting for approval in Buffer"];
    case "draft": return ["warn", "Draft in Buffer"];
    case "sending": return ["accent", "Publishing"];
    default: return ["good", p.due_at ? `Scheduled for ${when(p.due_at)}` : "In your Buffer queue"];
  }
}

export function PostRow({ post: p, onChange, showClip }: { post: Post; onChange: () => void; showClip?: boolean }) {
  const { ok, fail, confirm } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [tone, label] = postState(p);
  const run = async (fn: () => Promise<unknown>, done: string) => { setBusy(true); try { await fn(); ok(done); onChange(); } catch (e) { fail(e); } finally { setBusy(false); } };
  const dismiss = async () => {
    if (p.status === "unknown" && !(await confirm({ title: "Remove this entry?", body: "Check your Buffer queue first. If the post is there, it will still go out.", action: "Remove entry", danger: true }))) return;
    run(() => api(`/posts/${p.id}`, { method: "DELETE" }), "Entry removed.");
  };
  return (
    <li className="py-4">
      <div className="flex items-start gap-3">
        <ServiceIcon service={p.service} className="mt-0.5 text-muted" />
        <div className="min-w-0 flex-1">
          {showClip && (p.clip_id ? <Link href={clipUrl(p.clip_id, "post")} className="block truncate font-medium hover:underline">{p.clip_title}</Link> : <p className="text-muted">Clip deleted</p>)}
          <p className={showClip ? "truncate text-sm text-muted" : "truncate font-medium"}>{p.channel_name}, {ago(p.created_at)}</p>
          <div className="mt-2"><Badge tone={tone}>{label}</Badge></div>
          {p.error_message && <p className="mt-2 text-sm leading-relaxed break-words text-bad">{p.error_message}</p>}
          {p.job && <div className="mt-3 max-w-sm"><ProgressBar value={p.job.progress} label="Sending" /></div>}
          {(p.status === "failed" || p.status === "unknown" || p.link || p.buffer_status === "error") && (
            <div className="mt-3 flex flex-wrap gap-2">
              {p.status === "failed" && p.clip_id && <Button size="sm" busy={busy} onClick={() => run(() => api(`/posts/${p.id}/retry`, { method: "POST" }), "Sending again.")}><RotateCcw className="size-3.5" aria-hidden />Try again</Button>}
              {p.link && <LinkButton size="sm" href={p.link}><ExternalLink className="size-3.5" aria-hidden />View post</LinkButton>}
              {!p.link && <LinkButton size="sm" href="https://publish.buffer.com"><ExternalLink className="size-3.5" aria-hidden />Open Buffer</LinkButton>}
              {p.clip_id && !p.link && <LinkButton size="sm" href={`/api/clips/${p.clip_id}/download`} download>Download MP4</LinkButton>}
            </div>
          )}
        </div>
        {(p.status === "failed" || p.status === "unknown") && <IconButton label="Remove entry" onClick={dismiss} disabled={busy}><X className="size-4" /></IconButton>}
      </div>
    </li>
  );
}
