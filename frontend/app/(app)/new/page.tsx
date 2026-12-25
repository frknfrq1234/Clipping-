"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ClipOptionsForm, type ClipOptions } from "@/components/clip-options";
import { Thumb } from "@/components/bits";
import { useMe } from "@/components/shell";
import { Button, Field, LinkButton, Notice, PageHeader, Segmented, Skeleton, useFeedback } from "@/components/ui";
import { Uploader } from "@/components/uploader";
import { ApiError, api, errorText, fetcher } from "@/lib/api";
import { BROWSER, projectUrl } from "@/lib/edition";
import { clock } from "@/lib/format";
import type { Project, Status, User } from "@/lib/types";

type Preview = { title: string; author: string; thumbnail: string | null; url: string; duration: number | null; can_import: boolean; hint: string | null };

export default function NewVideoPage() {
  const { data: me } = useMe();
  const { data: status } = useSWR<Status>("/status", fetcher);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="New video">{BROWSER ? "Your video is processed on this device and never uploaded." : "Start from a file on this device, or from one of your YouTube videos."}</PageHeader>
      {me && status ? <Form me={me} status={status} /> : <Skeleton className="h-96" />}
    </div>
  );
}

function Form({ me, status }: { me: User; status: Status }) {
  const router = useRouter();
  const { confirm } = useFeedback();
  const [source, setSource] = useState<"upload" | "youtube">("upload");
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [fileTitle, setFileTitle] = useState(""); // the title taken from the file name, replaced when another file is chosen
  const [url, setUrl] = useState("");
  const [yt, setYt] = useState<Preview | null>(null);
  const [looking, setLooking] = useState(false);
  const [rights, setRights] = useState(false);
  const [opts, setOpts] = useState<ClipOptions>({ target_duration: me.default_duration, clip_count: Math.min(5, status.max_clips), provider: "", focus: "" });
  const [error, setError] = useState("");
  const [linkError, setLinkError] = useState("");
  const [existing, setExisting] = useState("");
  const [busy, setBusy] = useState(false);

  const look = async () => {
    setLooking(true); setLinkError(""); setYt(null);
    try { setYt(await api<Preview>("/youtube/preview?url=" + encodeURIComponent(url))); } catch (e) { setLinkError(errorText(e)); } finally { setLooking(false); }
  };
  const submit = async (allow_duplicate = false) => {
    setBusy(true); setError(""); setExisting("");
    try {
      const p = await api<Project>("/projects", { json: { source, upload_id: uploadId, url: source === "youtube" ? url : null, title, rights_confirmed: rights, allow_duplicate, options: { ...opts, provider: opts.provider || null } } });
      router.push(projectUrl(p.id));
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.code === "duplicate_project") {
        setExisting(projectUrl(String(e.data?.project_id)));
        if (await confirm({ title: "Add this video again?", body: e.message, action: "Add it again" })) return submit(true);
      }
      setError(errorText(e));
    }
  };
  const ready = rights && (source === "upload" ? !!uploadId : !!yt);

  return (
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); if (ready) submit(); }}>
      <Segmented label="Source" value={source} onChange={(v) => { setSource(v); setError(""); }} options={[{ value: "upload", label: "Upload a file" }, { value: "youtube", label: "YouTube link" }]} />
      {source === "upload" ? (
        <div className="space-y-5">
          <Uploader maxMb={status.max_upload_mb} onFile={(f) => { setUploadId(null); if (f && (!title || title === fileTitle)) { const t = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "); setTitle(t); setFileTitle(t); } }} onDone={setUploadId} />
          <p className="-mt-2 text-sm text-muted">Videos can be up to {status.max_duration_minutes} minutes long.</p>
          <Field label="Title">{(id) => <input id={id} className="field" maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
        </div>
      ) : (
        BROWSER ? <Notice title="YouTube links can't be opened here" action={<Button size="sm" onClick={() => setSource("upload")}>Choose the file</Button>}>YouTube doesn&apos;t let websites read its videos, so clips can&apos;t be made from a link. For a video you own, get the file first: on a computer, YouTube Studio → Content → the menu next to the video → Download; on a phone, Google Takeout exports your own uploads. Then add that file here.</Notice> :
        <div className="space-y-4">
          <Field label="Video link">
            {(id) => <div className="flex gap-2"><input id={id} className="field" inputMode="url" placeholder="https://www.youtube.com/watch?v=…" value={url} onChange={(e) => { setUrl(e.target.value); setYt(null); setLinkError(""); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (url) look(); } }} /><Button onClick={look} busy={looking} disabled={!url.trim()}>Find</Button></div>}
          </Field>
          {linkError && <Notice tone="bad" action={<Button size="sm" onClick={() => setSource("upload")}>Upload a file</Button>}>{linkError}</Notice>}
          {yt && (
            <div className="card animate-rise p-3">
              <div className="flex gap-4"><Thumb src={yt.thumbnail} className="w-36 shrink-0" /><div className="min-w-0 self-center"><p className="line-clamp-2 font-medium">{yt.title}</p><p className="mt-1 text-sm text-muted">{yt.author}{yt.duration ? `, ${clock(yt.duration)}` : ""}</p></div></div>
              {yt.hint && <div className="mt-3"><Notice title="You'll need the original file">This server doesn&apos;t copy videos from YouTube, because YouTube&apos;s terms don&apos;t allow it. We&apos;ll save the details, then you attach the file. {yt.hint}</Notice></div>}
            </div>
          )}
        </div>
      )}
      <fieldset className="card p-5"><legend className="sr-only">Clip options</legend><ClipOptionsForm value={opts} onChange={setOpts} max={status.max_clips} /></fieldset>
      <label className="flex items-start gap-3 text-[15px] leading-relaxed"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-1 size-5 shrink-0 accent-[var(--accent)]" />I own this video or have permission to use it, including the music and people in it.</label>
      {error && <Notice tone="bad" action={existing ? <LinkButton size="sm" href={existing}>Open it</LinkButton> : undefined}>{error}</Notice>}
      <Button type="submit" variant="primary" busy={busy} disabled={!ready} className="w-full sm:w-auto">{source === "youtube" && yt && !yt.can_import ? "Save and attach the file" : "Create clips"}</Button>
    </form>
  );
}
