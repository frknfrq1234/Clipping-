"use client";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import useSWR from "swr";
import { Assistant } from "@/components/assistant";
import { ProjectBadge, Thumb, transcriptLabel } from "@/components/bits";
import { ClipCard } from "@/components/clip-card";
import { ClipOptionsForm, type ClipOptions } from "@/components/clip-options";
import { Badge, Button, Empty, IconButton, LoadError, Modal, Notice, ProgressBar, Skeleton, Switch, Tabs, useFeedback } from "@/components/ui";
import { SrtLink } from "@/components/srt-link";
import { Uploader } from "@/components/uploader";
import { api, fetcher } from "@/lib/api";
import { BROWSER, clipUrl } from "@/lib/edition";
import { clock, plural, span } from "@/lib/format";
import type { Clip, Moment, Project, Status } from "@/lib/types";

type Detail = Project & { clips: Clip[]; moments: Moment[] };
type Tab = "clips" | "moments" | "transcript" | "assistant";

export function ProjectPage({ id }: { id: string }) {
  const router = useRouter();
  const { fail, ok, confirm } = useFeedback();
  const { data: p, error, mutate } = useSWR<Detail>(`/projects/${id}`, fetcher, { refreshInterval: (d) => (d?.job || d?.clips.some((c) => c.job) ? 2000 : 0) });
  const { data: status } = useSWR<Status>("/status", fetcher);
  const [tab, setTab] = useState<Tab>("clips");
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);
  if (error && !p) return <LoadError error={error} retry={() => mutate()} />;
  if (!p) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-40" /><Skeleton className="h-72" /></div>;

  const act = async (run: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await run(); if (done) ok(done); await mutate(); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: "Delete this video?", body: `The video, its transcript and ${plural(p.clips.length, "clip")} are removed for good.${BROWSER ? "" : " Posts already in Buffer stay there."}`, action: "Delete video", danger: true }))) return;
    try { await api(`/projects/${id}`, { method: "DELETE" }); ok("Video deleted."); router.replace("/projects"); } catch (e) { fail(e); }
  };
  const working = p.status === "queued" || p.status === "processing";

  return (
    <>
      <header className="mb-6 flex flex-col gap-5 sm:flex-row">
        <Thumb src={p.thumbnail} className="w-full shrink-0 sm:w-64" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2"><Title p={p} onSave={(title) => act(() => api(`/projects/${id}`, { method: "PATCH", json: { title } }))} /><IconButton label="Delete video" onClick={remove}><Trash2 className="size-4" /></IconButton></div>
          <p className="mt-1 text-muted">{[p.author, p.duration != null && clock(p.duration), p.width && `${p.width}×${p.height}`].filter(Boolean).join(" · ")}</p>
          <div className="mt-3 flex flex-wrap gap-2"><ProjectBadge status={p.status} />{p.has_source && <Badge tone={p.transcript_status === "ready" ? "good" : p.transcript_status === "failed" ? "bad" : "neutral"}>{transcriptLabel(p)}</Badge>}{p.status === "ready" ? <Badge>{plural(p.clips.length, "clip")}</Badge> : p.estimated_clips != null && <Badge>About {plural(p.estimated_clips, "clip")} expected</Badge>}</div>
          {p.status === "ready" && <p className="mt-3 text-sm text-muted">Analysed by {p.analysis_provider} in {span(p.processing_seconds)}.</p>}
          {p.source_url && <a href={p.source_url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-accent-ink hover:underline">View on YouTube</a>}
        </div>
      </header>

      <div className="space-y-4">
        {working && p.job && <div className="card p-4"><div className="mb-3 flex items-center justify-between gap-3"><p role="status">{p.job.stage}</p><Button size="sm" variant="ghost" disabled={busy || p.job.cancel_requested} onClick={() => act(() => api(`/jobs/${p.job!.id}/cancel`, { method: "POST" }))}>Cancel</Button></div><ProgressBar value={p.job.progress} label="Processing" /><p className="mt-3 text-sm text-muted">{BROWSER ? "This works on your own device, so leave the page open and the screen on. If it closes, the step it was on restarts when you open the site again; finished steps are kept." : "You can leave this page. Processing continues on the server."}</p></div>}
        {p.notice && <Notice tone={p.status === "awaiting_source" ? "warn" : "info"} title={p.status === "awaiting_source" ? "Attach the video file" : undefined}>{p.notice}</Notice>}
        {p.status === "awaiting_source" && status && <Uploader maxMb={status.max_upload_mb} onDone={(upload_id) => act(() => api(`/projects/${id}/source`, { json: { upload_id } }), "Video attached. Processing has started.")} />}
        {(p.status === "failed" || p.status === "cancelled") && <Notice tone={p.status === "failed" ? "bad" : "info"} title={p.status === "failed" ? "Processing stopped" : "Processing was cancelled"} action={<Button size="sm" busy={busy} onClick={() => act(() => api(`/projects/${id}/process`, { method: "POST" }), "Continuing from where it stopped.")}>Continue processing</Button>}>{p.status === "failed" ? p.error_message : "Finished steps are kept."}</Notice>}
        {p.status === "ready" && p.analysis_note && <Notice>{p.analysis_note}</Notice>}
      </div>

      {p.proxy && (
        <div className="mt-7">
          <div className="mb-5"><Tabs label="Video details" value={tab} onChange={setTab} tabs={[{ value: "clips", label: `Clips (${p.clips.length})` }, { value: "moments", label: `Moments (${p.moments.length})` }, { value: "transcript", label: "Transcript" }, ...(BROWSER ? [] : [{ value: "assistant" as const, label: "Assistant" }])]} /></div>
          {tab === "clips" && (
            <>
              {p.status === "ready" && <div className="mb-4 flex flex-wrap gap-2"><Button onClick={() => setFinding(true)}>Find more moments</Button><ManualClip p={p} onDone={(c) => router.push(clipUrl(c.id))} /></div>}
              {p.clips.length ? <div className="grid gap-4 md:grid-cols-2">{p.clips.map((c) => <ClipCard key={c.id} clip={c} onChange={() => mutate()} />)}</div> : <Empty title={working ? "Clips will appear here" : "No clips yet"}>{working ? "The first ones show up once the transcript has been analysed." : p.status === "ready" ? "No moment scored high enough to suggest. Try a shorter clip length, or cut one yourself." : "Processing has to finish first."}</Empty>}
            </>
          )}
          {tab === "moments" && <Moments p={p} onMake={(m) => act(() => api(`/projects/${id}/clips`, { json: { start: m.start, end: m.end, moment_id: m.id } }), "Clip created. It's being exported.")} />}
          {tab === "transcript" && <TranscriptView p={p} onChange={() => mutate()} />}
          {tab === "assistant" && <Assistant projectId={id} onChange={() => mutate()} />}
        </div>
      )}
      {status && <FindMore open={finding} onClose={() => setFinding(false)} p={p} max={status.max_clips} run={(json) => act(() => api(`/projects/${id}/analyse`, { json }), "Looking for more moments.")} />}
    </>
  );
}

function Title({ p, onSave }: { p: Project; onSave: (t: string) => void }) {
  const [v, setV] = useState<string | null>(null);
  if (v === null) return <h1 className="text-2xl font-semibold tracking-tight break-words"><button type="button" title="Rename" onClick={() => setV(p.title)} className="text-left hover:text-accent-ink">{p.title}</button></h1>;
  const save = () => { if (v.trim() && v.trim() !== p.title) onSave(v.trim()); setV(null); };
  return <input aria-label="Title" className="field text-lg" autoFocus maxLength={300} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setV(null); }} />;
}

function Moments({ p, onMake }: { p: Detail; onMake: (m: Moment) => void }) {
  if (!p.moments.length) return <Empty title="No moments found">They appear here once the video has been analysed.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {p.moments.map((m) => (
        <li key={m.id} className="flex flex-wrap items-start gap-x-5 gap-y-3 py-4">
          <span className="w-9 text-2xl leading-7 font-semibold text-accent-ink tabular-nums" title="Score out of 100">{m.score}</span>
          <div className="min-w-0 flex-1 basis-60"><p className="font-medium">{m.title}</p><p className="mt-0.5 text-sm text-muted tabular-nums">{clock(m.start)} to {clock(m.end)}, {Math.round(m.end - m.start)}s · {m.category} · {m.provider}</p><p className="mt-1.5 max-w-prose leading-relaxed text-muted">{m.reason}</p></div>
          {m.used ? <Badge tone="good">Clip made</Badge> : <Button size="sm" onClick={() => onMake(m)}><Plus className="size-4" aria-hidden />Create clip</Button>}
        </li>
      ))}
    </ul>
  );
}

function TranscriptView({ p, onChange }: { p: Project; onChange: () => void }) {
  const { data, error, mutate } = useSWR<{ status: string; language: string | null; engine: string | null; segments: { id: number; s: number; e: number; text: string }[] }>(`/projects/${p.id}/transcript`, fetcher);
  const { ok, fail } = useFeedback();
  const file = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const upload = async (f: File) => {
    const body = new FormData();
    body.append("file", f);
    try { const r = await api<{ words: number }>(`/projects/${p.id}/subtitles`, { body }); ok(`Subtitles loaded, ${r.words} words. Existing clips keep their captions until you reset them.`); mutate(); onChange(); } catch (e) { fail(e); } finally { if (file.current) file.current.value = ""; }
  };
  if (error) return <LoadError error={error} retry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  const seek = (t: number) => { const v = video.current; if (v) { v.currentTime = t; v.play().catch(() => undefined); } };
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <div className="order-first lg:order-last"><video ref={video} src={p.proxy!} controls playsInline preload="metadata" className="sticky top-20 w-full rounded-xl bg-black" />
        <div className="mt-4 flex flex-wrap gap-2"><input ref={file} type="file" accept=".srt,.vtt" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /><Button size="sm" onClick={() => file.current?.click()}>Use my own subtitles</Button>{data.segments.length > 0 && <SrtLink path={`/projects/${p.id}/transcript.srt`} title={p.title} />}</div>
        {data.engine && <p className="mt-3 text-sm text-muted">{data.language ? `Language: ${new Intl.DisplayNames(["en"], { type: "language" }).of(data.language)}. ` : ""}Source: {data.engine}.</p>}
      </div>
      {data.segments.length ? <ol className="max-w-prose space-y-1">{data.segments.map((s) => <li key={s.id}><button type="button" onClick={() => seek(s.s)} className="flex w-full gap-4 rounded-lg px-2 py-2 text-left leading-relaxed hover:bg-raised"><span className="w-12 shrink-0 text-sm leading-[inherit] text-accent-ink tabular-nums">{clock(s.s)}</span><span>{s.text}</span></button></li>)}</ol> : <Empty title={p.job ? "Transcribing" : "No transcript"}>{p.job ? "The text appears here when it's done." : "Upload an SRT or VTT file if you have one, and it will be used for captions."}</Empty>}
    </div>
  );
}

function ManualClip({ p, onDone }: { p: Project; onDone: (c: Clip) => void }) {
  const [open, setOpen] = useState(false);
  const [r, setR] = useState<[number, number]>([0, Math.min(p.duration ?? 60, p.options.target_duration ?? 60)]);
  const [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const { fail } = useFeedback();
  const now = () => Math.round((video.current?.currentTime ?? 0) * 10) / 10;
  const len = r[1] - r[0];
  const make = async () => { setBusy(true); try { onDone(await api<Clip>(`/projects/${p.id}/clips`, { json: { start: r[0], end: r[1], render: false } })); } catch (e) { fail(e); setBusy(false); } };
  return (
    <>
      <Button onClick={() => setOpen(true)}>Cut a clip yourself</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Cut a clip yourself" description="Play the video and mark where the clip starts and ends. You can fine-tune it in the editor." wide>
        <video ref={video} src={p.proxy!} controls playsInline preload="metadata" className="max-h-[50dvh] w-full rounded-xl bg-black" />
        <div className="mt-4 grid grid-cols-2 gap-3"><Button onClick={() => setR([now(), Math.max(r[1], Math.min(p.duration!, now() + 3))])}>Start here ({clock(r[0], true)})</Button><Button onClick={() => setR([Math.min(r[0], Math.max(0, now() - 3)), now()])}>End here ({clock(r[1], true)})</Button></div>
        <div className="mt-4 flex items-center justify-between gap-3"><p className={len < 3 || len > 180 ? "text-sm text-bad" : "text-sm text-muted"}>{len.toFixed(1)} seconds{(len < 3 || len > 180) && ". A clip must be 3 to 180 seconds long."}</p><Button variant="primary" busy={busy} disabled={len < 3 || len > 180} onClick={make}>Open in editor</Button></div>
      </Modal>
    </>
  );
}

function FindMore({ open, onClose, p, max, run }: { open: boolean; onClose: () => void; p: Project; max: number; run: (o: object) => Promise<boolean> }) {
  const [o, setO] = useState<ClipOptions>({ target_duration: p.options.target_duration ?? 60, clip_count: p.options.clip_count ?? 5, provider: "", focus: p.options.focus ?? "" });
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Find more moments" description="The transcript is analysed again. Clips you already have are kept.">
      <ClipOptionsForm value={o} onChange={setO} max={max} speech={false} />
      <div className="mt-3"><Switch label="Create and export the clips" hint="Turn off to review the moments first." checked={auto} onChange={setAuto} /></div>
      <Button variant="primary" className="mt-4 w-full" busy={busy} onClick={async () => { setBusy(true); if (await run({ ...o, provider: o.provider || null, auto_create: auto })) onClose(); setBusy(false); }}>Analyse again</Button>
    </Modal>
  );
}
