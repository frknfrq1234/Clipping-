"use client";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { Button, Empty, Field, IconButton, LoadError, Modal, Notice, PageHeader, Skeleton, useFeedback } from "@/components/ui";
import { api, errorText, fetcher } from "@/lib/api";
import { bytes, clock } from "@/lib/format";
import type { Music } from "@/lib/types";

export default function MusicPage() {
  const { data, error, mutate } = useSWR<Music[]>("/music", fetcher);
  const { fail, ok, confirm } = useFeedback();
  const [open, setOpen] = useState(false);
  const remove = async (m: Music) => {
    if (!(await confirm({ title: `Delete “${m.name}”?`, body: "Finished exports keep their sound.", action: "Delete track", danger: true }))) return;
    try { await api(`/music/${m.id}`, { method: "DELETE" }); ok("Track deleted."); mutate(); } catch (e) { fail(e); }
  };
  return (
    <>
      <PageHeader title="Music" action={<Button variant="primary" onClick={() => setOpen(true)}>Add track</Button>}>Tracks you may use under your clips. Add only music you have a licence for.</PageHeader>
      {error && !data ? <LoadError error={error} retry={() => mutate()} /> : !data ? <Skeleton className="h-48" /> : data.length ? (
        <ul className="divide-y divide-line">
          {data.map((m) => <li key={m.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 py-4"><div className="min-w-0 flex-1 basis-56"><p className="truncate font-medium">{m.name}</p><p className="mt-0.5 text-sm text-muted">{clock(m.duration)}, {bytes(m.size_bytes)}</p><p className="mt-0.5 text-sm break-words text-muted">Licence: {m.license_note}</p></div><audio controls preload="none" src={m.url} className="h-10 max-w-full flex-1 basis-60" /><IconButton label={`Delete ${m.name}`} onClick={() => remove(m)}><Trash2 className="size-4" /></IconButton></li>)}
        </ul>
      ) : <Empty title="No music yet" action={<Button onClick={() => setOpen(true)}>Add track</Button>}>The YouTube Audio Library is a good free source. Note the licence with each track, so you can answer a copyright claim later.</Empty>}
      <Modal open={open} onClose={() => setOpen(false)} title="Add a track"><AddTrack onDone={() => { setOpen(false); mutate(); }} /></Modal>
    </>
  );
}

function AddTrack({ onDone }: { onDone: () => void }) {
  const { ok } = useFeedback();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return setError("Choose an audio file.");
    const body = new FormData();
    body.append("file", file); body.append("name", name); body.append("license_note", note);
    setBusy(true); setError("");
    try { await api("/music", { body }); ok("Track added."); onDone(); } catch (x) { setError(errorText(x)); setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Audio file" hint="MP3, M4A, WAV, OGG or FLAC, up to 60 MB.">{(id) => <input id={id} type="file" accept="audio/*" className="field py-2 file:mr-3 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-accent-ink" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !name) setName(f.name.replace(/\.[^.]+$/, "").slice(0, 200)); }} />}</Field>
      <Field label="Name">{(id) => <input id={id} className="field" maxLength={200} required value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Licence" hint="Where it's from and what allows you to use it.">{(id) => <input id={id} className="field" minLength={3} maxLength={500} required placeholder="YouTube Audio Library, no attribution needed" value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      {error && <Notice tone="bad">{error}</Notice>}
      <Button type="submit" variant="primary" busy={busy} className="w-full">Add track</Button>
    </form>
  );
}
