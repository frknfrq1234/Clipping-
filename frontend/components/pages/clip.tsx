"use client";
import { ArrowLeft, Download, Pause, Play, Redo2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import useSWR from "swr";
import { useDraft, type SaveState } from "@/components/editor/draft";
import { CaptionsPanel, ExtrasPanel, FramePanel, SoundPanel, StylePanel, TrimPanel } from "@/components/editor/panels";
import { usePlayer, useTime, type Player } from "@/components/editor/player";
import { PostPanel } from "@/components/editor/post-panel";
import { Stage, useFonts } from "@/components/editor/stage";
import { Button, IconButton, LinkButton, LoadError, Notice, ProgressBar, Segmented, Skeleton, Tabs, cx, useFeedback } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import { fileName, projectUrl } from "@/lib/edition";
import { bytes, clock } from "@/lib/format";
import type { FullClip, Music } from "@/lib/types";

const TABS = [["trim", "Trim"], ["captions", "Captions"], ["style", "Style"], ["frame", "Frame"], ["extras", "Title & extras"], ["sound", "Sound"], ["post", "Post"]] as const;
type Tab = (typeof TABS)[number][0];

export function ClipPage({ id }: { id: string }) {
  const { data, error, mutate } = useSWR<FullClip>(`/clips/${id}`, fetcher);
  if (data) return <Suspense><Editor key={id} initial={data} /></Suspense>;
  if (error) return <div className="max-lg:p-4"><LinkButton href="/clips" className="mb-4 lg:hidden">Back to clips</LinkButton><LoadError error={error} retry={() => mutate()} /></div>;
  return <div className="grid gap-6 max-lg:p-4 lg:grid-cols-[340px_1fr]" aria-busy="true"><Skeleton className="aspect-[9/16] max-lg:mx-auto max-lg:h-[44dvh]" /><Skeleton className="h-96" /></div>;
}

function Editor({ initial }: { initial: FullClip }) {
  const q = useSearchParams().get("tab");
  const [tab, setTab] = useState<Tab>(TABS.some(([t]) => t === q) ? (q as Tab) : "trim");
  const [view, setView] = useState<"live" | "rendered">("live");
  const { fail, ok } = useFeedback();
  const { data, mutate } = useSWR<FullClip>(`/clips/${initial.id}`, fetcher, { refreshInterval: (c) => (c?.job || ["queued", "running"].includes(c?.preview_job?.status ?? "") ? 1500 : 0), onSuccess: (c) => d.adopt(c) });
  const clip = data ?? initial;
  const d = useDraft(initial, (c) => mutate(c, { revalidate: false }));
  const { draft, edit } = d;
  const player = usePlayer(draft.start, draft.end, draft.style.audio.music_volume);
  const { fonts } = useFonts();
  const { data: music } = useSWR<Music[]>("/music", fetcher);
  const track = music?.find((m) => m.id === draft.style.audio.music_id)?.url ?? null;
  const { toggle, pause } = player;
  const { undo, redo } = d;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el as HTMLInputElement).type !== "range") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (e.key === " " && !/^(BUTTON|A|VIDEO)$/.test(el.tagName)) { e.preventDefault(); toggle(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [toggle, undo, redo]);

  const act = async (path: string) => {
    if (!(await d.flush())) return;
    try { await mutate(await api<FullClip>(`/clips/${clip.id}/${path}`, { method: "POST" }), { revalidate: false }); } catch (e) { fail(e); }
  };
  const render = () => act("render");
  const show = (v: typeof view) => { pause(); setView(v); if (v === "rendered" && !clip.preview) act("preview"); };
  const reload = async () => { const c = await mutate(); if (c) d.adopt(c, true); };
  const cancel = async () => { try { await api(`/jobs/${clip.job!.id}/cancel`, { method: "POST" }); ok("Cancelling the export."); mutate(); } catch (e) { fail(e); } };
  const changed = d.save.state !== "saved" || clip.stale;
  const p = { clip, draft, edit, player };
  const wide = tab === "post";

  return (
    <div className="flex h-dvh flex-col lg:block lg:h-auto">
      <header className="flex items-center gap-1 border-b border-line px-1.5 py-1.5 lg:mb-6 lg:gap-2 lg:border-0 lg:p-0">
        <Link href={projectUrl(clip.project_id)} aria-label={`Back to ${clip.project.title}`} className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"><ArrowLeft className="size-5" /></Link>
        <div className="min-w-0 flex-1"><input key={draft.title} aria-label="Clip title" defaultValue={draft.title} maxLength={200} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== draft.title) edit({ title: v }); else e.target.value = draft.title; }} className="w-full truncate rounded-lg bg-transparent px-1.5 font-semibold hover:bg-raised focus:bg-raised focus:outline-none lg:text-xl" /><SaveNote s={d.save} /></div>
        <IconButton label="Undo" onClick={undo} disabled={!d.canUndo}><Undo2 className="size-[18px]" /></IconButton>
        <IconButton label="Redo" onClick={redo} disabled={!d.canRedo} className="max-sm:hidden"><Redo2 className="size-[18px]" /></IconButton>
        {clip.job ? <Button size="sm" onClick={cancel} disabled={clip.job.cancel_requested} title="Cancel export"><span className="tabular-nums">{clip.job.status === "queued" ? "Waiting" : `${Math.round(clip.job.progress * 100)}%`}</span><span className="text-muted">Cancel</span></Button>
          : clip.download && !changed ? <LinkButton href={clip.download} download={fileName(clip.title, ".mp4")} variant="primary" className="max-lg:min-h-10"><Download className="size-4" aria-hidden />MP4</LinkButton>
          : <Button variant="primary" onClick={render} disabled={!clip.project.can_render} className="max-lg:min-h-10">Export</Button>}
      </header>

      {(d.save.state === "conflict" || d.save.state === "error" || (clip.status === "failed" && !clip.job) || !clip.project.can_render) && (
        <div className="space-y-2 p-3 lg:mb-5 lg:p-0">
          {d.save.state === "conflict" && <Notice tone="bad" title="Not saved" action={<Button size="sm" onClick={reload}>Load the newer version</Button>}>{d.save.message} Loading it discards your unsaved changes here.</Notice>}
          {d.save.state === "error" && <Notice tone="bad" title="Your last change isn't saved" action={<Button size="sm" onClick={() => d.flush()}>Save again</Button>}>{d.save.message}</Notice>}
          {clip.status === "failed" && !clip.job && <Notice tone="bad" title="The export failed" action={<Button size="sm" onClick={render}>Try again</Button>}>{clip.error_message}</Notice>}
          {!clip.project.can_render && <Notice tone="warn">The original video has been removed from storage, so this clip can&apos;t be exported again.{clip.download && " The last export can still be downloaded."}</Notice>}
        </div>
      )}
      {clip.job && <div className="lg:mb-5"><ProgressBar value={clip.job.progress} label="Export" /></div>}

      <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:gap-8">
        <div className={cx("flex flex-col items-center gap-2 px-4 py-3 lg:sticky lg:top-6 lg:p-0", wide && "max-lg:hidden")}>
          <Segmented label="Preview" value={view} onChange={show} className="w-full max-w-64 max-lg:hidden" options={[{ value: "live", label: "Live" }, { value: "rendered", label: "Rendered" }]} />
          <div className="relative h-[min(40dvh,420px)] lg:h-auto lg:w-full">
            <div className={cx("flex h-full justify-center lg:aspect-[9/16]", view === "rendered" && "invisible")}><Stage clip={clip} draft={draft} player={player} musicUrl={track} /></div>
            {view === "rendered" && <Rendered clip={clip} changed={d.save.state !== "saved"} onRender={() => act("preview")} />}
          </div>
          <Transport player={player} start={draft.start} end={draft.end} live={view === "live"} onView={() => show(view === "live" ? "rendered" : "live")} />
          {clip.output && <p className="text-center text-sm text-muted max-lg:hidden">{changed ? "Edited since the last export. " : `${clip.output.width}×${clip.output.height}, ${bytes(clip.size_bytes)}. `}{changed && clip.download && <a className="text-accent-ink hover:underline" href={clip.download} download={fileName(clip.title, ".mp4")}>Download the last one</a>}</p>}
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-line max-lg:border-t lg:min-h-[560px]">
          <div className="max-lg:px-2"><Tabs label="Editor" value={tab} onChange={(t) => { setTab(t); if (t === "post") pause(); }} tabs={TABS.map(([value, label]) => ({ value, label }))} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-10 lg:overflow-visible lg:px-0" role="tabpanel">
            {tab === "trim" && <TrimPanel {...p} />}
            {tab === "captions" && <CaptionsPanel {...p} api={d} />}
            {tab === "style" && <StylePanel {...p} fonts={fonts} />}
            {tab === "frame" && <FramePanel {...p} />}
            {tab === "extras" && <ExtrasPanel {...p} />}
            {tab === "sound" && <SoundPanel {...p} music={music} />}
            {tab === "post" && <PostPanel clip={clip} draft={draft} edit={edit} api={d} onExport={render} />}
          </div>
        </div>
      </div>
    </div>
  );
}

const SaveNote = ({ s }: { s: SaveState }) => <p className={cx("px-1.5 text-xs", s.state === "error" || s.state === "conflict" ? "text-bad" : "text-faint")} aria-live="polite">{{ saved: "Saved", saving: "Saving…", dirty: "Saving…", error: "Not saved", conflict: "Not saved" }[s.state]}</p>;

function Transport({ player, start, end, live, onView }: { player: Player; start: number; end: number; live: boolean; onView: () => void }) {
  const t = useTime(player);
  const at = Math.min(end - start, Math.max(0, t - start));
  return (
    <div className="flex w-full max-w-80 items-center gap-2">
      {live && <><IconButton label={player.playing ? "Pause" : "Play"} onClick={player.toggle} className="bg-raised text-ink">{player.playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 translate-x-px fill-current" />}</IconButton>
        <input type="range" aria-label="Position in clip" min={0} max={end - start} step={0.05} value={at} style={{ "--fill": `${(at / (end - start)) * 100}%` } as React.CSSProperties} onChange={(e) => player.seek(start + Number(e.target.value))} />
        <span className="w-10 shrink-0 text-right text-sm text-muted tabular-nums">{clock(at)}</span></>}
      <Button size="sm" variant="ghost" className={cx("lg:hidden", !live && "mx-auto")} onClick={onView}>{live ? "Rendered" : "Back to live"}</Button>
    </div>
  );
}

/** The real renderer's output at low resolution: exact camera movement, wrapping, music and loudness. */
function Rendered({ clip, changed, onRender }: { clip: FullClip; changed: boolean; onRender: () => void }) {
  const j = clip.preview_job;
  const live = j && ["queued", "running"].includes(j.status);
  return (
    <div className="absolute inset-0 mx-auto grid aspect-[9/16] h-full place-items-center overflow-hidden rounded-2xl bg-black lg:w-full">
      {clip.preview && !changed ? <video key={clip.preview} src={clip.preview} controls autoPlay playsInline className="size-full" />
        : live ? <div className="w-4/5 space-y-3 text-center text-sm text-white/80"><ProgressBar value={j.progress} label="Preview" /><p>{j.stage}</p></div>
        : <div className="w-4/5 space-y-3 text-center text-sm text-white/80"><p>{j?.status === "failed" ? j.error_message : clip.preview ? "Saving your changes…" : "The clip changed since the last rendered preview."}</p><Button size="sm" onClick={onRender}>Render preview</Button></div>}
    </div>
  );
}
