"use client";
import { useState } from "react";
import { useSWRConfig } from "swr";
import { useMe } from "@/components/shell";
import { SpeechChoice } from "@/components/speech-choice";
import { Button, PageHeader, Segmented, Skeleton, Slider, useFeedback } from "@/components/ui";
import { api } from "@/lib/api";
import type { User } from "@/lib/types";

export default function SettingsPage() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader title="Settings">Saved in this browser.</PageHeader>
      {me ? <div className="max-w-xl space-y-10"><Length me={me} /><SpeechChoice /><Quality me={me} /><Data /><About /></div> : <Skeleton className="h-80" />}
    </>
  );
}
function Length({ me }: { me: User }) {
  const { mutate } = useMe();
  const { ok, fail } = useFeedback();
  const [len, setLen] = useState(me.default_duration);
  const save = async () => { try { await mutate(await api<User>("/auth/me", { method: "PATCH", json: { default_duration: len } }), { revalidate: false }); ok("Saved."); } catch (e) { fail(e); } };
  return <section className="space-y-4"><Slider label="Usual clip length" value={len} min={10} max={180} step={5} format={(v) => `${v} seconds`} onChange={setLen} /><Button onClick={save} disabled={len === me.default_duration}>Save</Button></section>;
}
function Quality({ me }: { me: User }) {
  const { mutate } = useMe();
  const { ok, fail } = useFeedback();
  const now = me.export_quality ?? "high";
  const pick = async (export_quality: "high" | "fast") => {
    try { await mutate(await api<User>("/auth/me", { method: "PATCH", json: { export_quality } }), { revalidate: false }); ok(export_quality === "fast" ? "Exports will be 720p from now on." : "Exports will be 1080p from now on."); } catch (e) { fail(e); }
  };
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Export quality</h2>
      <Segmented label="Export quality" value={now} onChange={pick} options={[{ value: "high", label: "1080 × 1920" }, { value: "fast", label: "720 × 1280, faster" }]} />
      <p className="text-sm leading-relaxed text-muted">720p takes roughly half the time to export and gives a smaller file to upload; on a phone screen both fill the frame. Only clips exported after you change this are affected.</p>
    </section>
  );
}
function Data() {
  const { mutate } = useSWRConfig();
  const { ok, fail, confirm } = useFeedback();
  const clear = async () => {
    if (!(await confirm({ title: "Delete everything?", body: "All videos, clips, music and settings kept in this browser are removed for good. MP4 files you downloaded stay.", action: "Delete everything", danger: true }))) return;
    try { await api("/everything", { method: "DELETE" }); await mutate(() => true); ok("Everything was deleted."); } catch (e) { fail(e); }
  };
  return (
    <section>
      <h2 className="text-lg font-semibold">Your videos</h2>
      <p className="mt-2 mb-4 max-w-prose leading-relaxed text-muted">Videos and clips are kept only in this browser. They are never uploaded, so they don&apos;t appear on your other devices, and clearing this site&apos;s data deletes them. Download the clips you want to keep.</p>
      <Button variant="danger" onClick={clear}>Delete everything</Button>
    </section>
  );
}
const About = () => (
  <section>
    <h2 className="text-lg font-semibold">What needs a server</h2>
    <p className="mt-2 max-w-prose leading-relaxed text-muted">This edition does all its work on your device. Analysis with OpenAI or Claude, automatic posting through Buffer, the ChatGPT connection and accounts need the server edition, because their keys must not be stored on a public website. <a className="text-accent-ink hover:underline" href="https://github.com/frknfrq1234/Clipping-#readme" target="_blank" rel="noreferrer">How to run it</a></p>
  </section>
);
