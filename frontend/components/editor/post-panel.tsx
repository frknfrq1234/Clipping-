"use client";
import { Copy, Download, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ServiceIcon, serviceName } from "@/components/bits";
import { PostRow } from "@/components/posts";
import { Badge, Button, Field, LinkButton, Notice, Segmented, Skeleton, Switch, Tabs, cx, useFeedback } from "@/components/ui";
import { ShareClip } from "@/components/share";
import { api, fetcher } from "@/lib/api";
import { BROWSER } from "@/lib/edition";
import type { Buffer, Channel, FullClip, Post, Social } from "@/lib/types";
import type { Draft, DraftApi, Edit } from "./draft";

const LIMITS = { youtube: 5000, instagram: 2200, facebook: 5000, tiktok: 2200 } as const;
type Platform = keyof typeof LIMITS;
const platforms = Object.keys(LIMITS) as Platform[];

export function PostPanel({ clip, draft, edit, api: d, onExport }: { clip: FullClip; draft: Draft; edit: Edit; api: DraftApi; onExport: () => void }) {
  const { ok, fail } = useFeedback();
  const [platform, setPlatform] = useState<Platform>("youtube");
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const s = draft.social;
  const up = (patch: Partial<Social>) => edit({ social: { ...s, ...patch } }, "social:" + Object.keys(patch)[0]);
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); ok("Copied."); } catch { fail(new Error("Your browser blocked copying. Select the text and copy it yourself.")); } };
  const write = async () => {
    setBusy(true);
    try { if (await d.flush()) { d.adopt(await api<FullClip>(`/clips/${clip.id}/social`, { json: { instructions: ask } }), true); ok("New text written. Undo brings the old text back."); } } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const text = s[platform] ?? "";
  return (
    <div className="space-y-8">
      {/* On a phone the reason for this tab is the finished video, so posting comes first. */}
      {BROWSER && <ShareClip clip={clip} onExport={onExport} caption={text} platform={platform} title={s.title ?? ""} />}
      <section className="space-y-4">
        {BROWSER ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-3.5"><p className="min-w-0 flex-1 basis-56 text-sm text-muted">This text was made from what is said in the clip. Changed the captions? Write it again.</p><Button size="sm" busy={busy} onClick={write}>Write again</Button></div> : <div className="rounded-xl border border-line p-3.5">
          <Field label="Write it for me" hint={s.source === "builtin" ? "The current text was made from the transcript without AI. Connect OpenAI or Claude for better writing." : "This replaces the title and all captions below."}>
            {(id) => <div className="flex gap-2"><input id={id} className="field" maxLength={500} placeholder="Make it funny, in Hinglish" value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && write()} /><Button busy={busy} onClick={write}>{!busy && <Sparkles className="size-4" aria-hidden />}Write</Button></div>}
          </Field>
        </div>}
        <Field label="Title" hint={`${(s.title ?? "").length} of 100. Used as the YouTube title.`}>{(id) => <input id={id} className="field" maxLength={100} value={s.title ?? ""} onChange={(e) => up({ title: e.target.value })} />}</Field>
        <Field label="Hook">{(id) => <div className="flex gap-2"><input id={id} className="field" maxLength={80} value={s.hook ?? ""} onChange={(e) => up({ hook: e.target.value })} /><Button disabled={!s.hook?.trim()} onClick={() => { edit({ style: { ...draft.style, hook: { ...draft.style.hook, enabled: true, text: s.hook } } }); ok("The hook is now the title at the start of the clip."); }}>Show in clip</Button></div>}</Field>
        <Field label="Description">{(id) => <textarea id={id} rows={3} className="field [field-sizing:content]" maxLength={1000} value={s.description ?? ""} onChange={(e) => up({ description: e.target.value })} />}</Field>
        <Hashtags value={s.hashtags ?? []} onChange={(hashtags) => up({ hashtags })} onCopy={() => copy((s.hashtags ?? []).map((h) => "#" + h).join(" "))} />
      </section>
      <section>
        <h2 className="mb-2 text-lg font-semibold">Caption for each platform</h2>
        <Tabs label="Platform" value={platform} onChange={setPlatform} tabs={platforms.map((p) => ({ value: p, label: <span className="flex items-center gap-2"><ServiceIcon service={p} className="size-4" />{serviceName(p)}</span> }))} />
        <textarea aria-label={`${serviceName(platform)} caption`} rows={6} className="field mt-3 [field-sizing:content]" maxLength={LIMITS[platform]} value={text} onChange={(e) => up({ [platform]: e.target.value })} />
        <div className="mt-1.5 flex items-center justify-between text-sm text-muted"><span className="tabular-nums">{text.length} of {LIMITS[platform]}</span><Button size="sm" variant="ghost" onClick={() => copy(text)}><Copy className="size-3.5" aria-hidden />Copy</Button></div>
        {platform === "youtube" && /[<>]/.test(text + (s.title ?? "")) && <p className="mt-1 text-sm text-bad">YouTube doesn&apos;t allow &lt; or &gt; in titles and descriptions.</p>}
      </section>
      {!BROWSER && <Publish clip={clip} draft={draft} d={d} onExport={onExport} />}
    </div>
  );
}

function Hashtags({ value, onChange, onCopy }: { value: string[]; onChange: (v: string[]) => void; onCopy: () => void }) {
  const text = value.map((h) => "#" + h).join(" ");
  // Uncontrolled while typing, so a half-written tag isn't rewritten under the cursor.
  return <Field label="Hashtags" hint="Separate them with spaces.">{(id) => <div className="flex gap-2"><input key={text} id={id} className="field" autoCapitalize="none" defaultValue={text} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={(e) => { const next = e.target.value.split(/[\s,]+/).map((x) => x.replace(/^#+/, "")).filter(Boolean).slice(0, 30); if (next.join() !== value.join()) onChange(next); }} /><Button aria-label="Copy hashtags" onClick={onCopy} disabled={!value.length}><Copy className="size-4" aria-hidden /></Button></div>}</Field>;
}

type Target = { scheduling_type: "automatic" | "notification"; privacy: "public" | "unlisted" | "private"; category_id: string; made_for_kids: boolean; share_to_feed: boolean };
type Mode = "addToQueue" | "customScheduled" | "shareNext" | "shareNow";

// The input shows local time, so its minimum has to be local too.
const soon = () => { const x = new Date(Date.now() + 5 * 60000); return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

function Publish({ clip, draft, d, onExport }: { clip: FullClip; draft: Draft; d: DraftApi; onExport: () => void }) {
  const { fail, confirm } = useFeedback();
  const { data: b } = useSWR<Buffer>("/buffer", fetcher);
  const { data: posts, mutate } = useSWR<Post[]>(`/posts?clip_id=${clip.id}`, fetcher, { refreshInterval: (p) => (p?.some((x) => x.job) ? 1500 : 0) });
  const [picked, setPicked] = useState<Record<string, Target>>({});
  const [mode, setMode] = useState<Mode>("addToQueue");
  const [due, setDue] = useState("");
  const [min, setMin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = clip.output && !clip.stale;
  const channels = b?.channels ?? [];
  const chosen = channels.filter((c) => picked[c.id]);
  const patch = (id: string, p: Partial<Target>) => setPicked((x) => ({ ...x, [id]: { ...x[id], ...p } }));
  const toggle = (c: Channel) => setPicked((x) => { const n = { ...x }; if (n[c.id]) delete n[c.id]; else n[c.id] = { scheduling_type: c.scheduling[0] ?? "automatic", privacy: "public", category_id: "22", made_for_kids: false, share_to_feed: true }; return n; });
  const reason = (c: Channel) => (!c.supported ? "Not a video platform we support" : c.disconnected ? "Reconnect it in Buffer" : c.locked ? "Locked by your Buffer plan" : null);

  const send = async (allow_repeat = false): Promise<void> => {
    setError("");
    if (mode === "shareNow" && !allow_repeat && !(await confirm({ title: "Publish right away?", body: `This goes live on ${chosen.map((c) => c.name).join(", ")} as soon as Buffer has processed it. It can't be undone from here.`, action: "Publish now" }))) return;
    setBusy(true);
    try {
      if (!(await d.flush())) throw new Error("Your latest changes couldn't be saved, so nothing was sent.");
      await api("/posts", { json: { clip_id: clip.id, mode, due_at: mode === "customScheduled" && due ? new Date(due).toISOString() : null, confirm_publish_now: mode === "shareNow", allow_repeat, targets: chosen.map((c) => ({ channel_id: c.id, text: draft.social[c.service as Platform] ?? "", title: draft.social.title || draft.title.slice(0, 100), ...picked[c.id] })) } });
      setPicked({});
      mutate();
    } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code === "already_sent") {
        setBusy(false);
        if (await confirm({ title: "Send it again?", body: err.message, action: "Send again" })) return send(true);
        return;
      }
      setError(err.message);
      if (!err.code) fail(e);
    } finally { setBusy(false); }
  };
  return (
    <section>
      <h2 className="text-lg font-semibold">Send with Buffer</h2>
      {!b ? <Skeleton className="mt-3 h-32" /> : !b.connected ? (
        <div className="mt-3"><Notice tone={b.last_error ? "bad" : "info"} title={b.last_error ? "Buffer needs to be reconnected" : "Buffer isn't connected"} action={<LinkButton size="sm" href="/settings?tab=buffer">{b.last_error ? "Reconnect" : "Connect Buffer"}</LinkButton>}>{b.last_error ?? "Connect your Buffer account to queue clips for YouTube, Instagram, Facebook and TikTok. You can also download the MP4 and post it yourself."}</Notice></div>
      ) : (
        <div className="mt-3 space-y-5">
          {!current && <Notice tone="warn" title={clip.job ? "The export is still running" : clip.stale ? "Export your latest changes first" : "Export this clip first"} action={!clip.job && <Button size="sm" onClick={onExport}>Export</Button>}>Buffer gets the finished MP4, so it has to be up to date.</Notice>}
          {!channels.length && <Notice action={<Link className="text-accent-ink hover:underline" href="/settings?tab=buffer">Refresh channels</Link>}>Your Buffer account has no channels yet. Add them in Buffer, then refresh.</Notice>}
          <ul className="space-y-2">
            {channels.map((c) => {
              const no = reason(c), t = picked[c.id];
              return (
                <li key={c.id} className={cx("rounded-xl border transition-colors", t ? "border-accent" : "border-line")}>
                  <label className={cx("flex min-h-14 items-center gap-3 px-3.5", no && "opacity-60")}><input type="checkbox" className="size-5 accent-[var(--accent)]" checked={!!t} disabled={!!no} onChange={() => toggle(c)} /><ServiceIcon service={c.service} /><span className="min-w-0 flex-1"><span className="block truncate">{c.name}</span><span className="block text-sm text-muted">{serviceName(c.service)}</span></span>{no ? <span className="text-right text-sm text-warn">{no}</span> : c.queue_paused && <Badge tone="warn">Queue paused</Badge>}</label>
                  {t && (
                    <div className="space-y-3 border-t border-line p-3.5">
                      {c.queue_paused && mode !== "shareNow" && <p className="text-sm text-warn">This channel&apos;s queue is paused in Buffer. Posts wait there until you resume it.</p>}
                      {c.scheduling.length > 1 ? <Segmented label="How it's published" value={t.scheduling_type} onChange={(scheduling_type) => patch(c.id, { scheduling_type })} options={[{ value: "automatic", label: "Publish for me" }, { value: "notification", label: "Remind me" }]} /> : null}
                      {t.scheduling_type === "notification" && <p className="text-sm text-muted">Buffer sends a reminder to your phone, and you finish the post in {serviceName(c.service)} yourself.</p>}
                      {c.service === "youtube" && <><div className="grid grid-cols-2 gap-3"><Field label="Visibility">{(id) => <select id={id} className="field" value={t.privacy} onChange={(e) => patch(c.id, { privacy: e.target.value as Target["privacy"] })}><option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option></select>}</Field><Field label="Category">{(id) => <select id={id} className="field" value={t.category_id} onChange={(e) => patch(c.id, { category_id: e.target.value })}>{Object.entries(b.categories).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field></div><Switch label="Made for kids" checked={t.made_for_kids} onChange={(made_for_kids) => patch(c.id, { made_for_kids })} /></>}
                      {c.service === "instagram" && <Switch label="Also show in the main feed" checked={t.share_to_feed} onChange={(share_to_feed) => patch(c.id, { share_to_feed })} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {chosen.length > 0 && (
            <div className="space-y-4">
              <Field label="When">{(id) => <select id={id} className="field" value={mode} onChange={(e) => { setMode(e.target.value as Mode); if (e.target.value === "customScheduled") { setMin(soon()); if (!due) setDue(soon()); } }}><option value="addToQueue">Add to the end of my queue</option><option value="shareNext">Next in my queue</option><option value="customScheduled">Pick a date and time</option><option value="shareNow">Publish now</option></select>}</Field>
              {mode === "customScheduled" && <Field label="Date and time" hint={`Your time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}>{(id) => <input id={id} type="datetime-local" className="field" min={min} value={due} onChange={(e) => setDue(e.target.value)} />}</Field>}
              <Button variant="primary" className="w-full" busy={busy} disabled={!current || (mode === "customScheduled" && !due)} onClick={() => send()}>{{ addToQueue: "Add to queue", shareNext: "Put next in queue", customScheduled: "Schedule", shareNow: "Publish now" }[mode]}</Button>
            </div>
          )}
          {error && <Notice tone="bad" title="Nothing was sent" action={clip.download && <LinkButton size="sm" href={clip.download} download><Download className="size-3.5" aria-hidden />Download MP4</LinkButton>}>{error}</Notice>}
        </div>
      )}
      {!!posts?.length && <div className="mt-6"><h3 className="font-medium">Sent from this clip</h3><ul className="divide-y divide-line">{posts.map((p) => <PostRow key={p.id} post={p} onChange={() => mutate()} />)}</ul></div>}
    </section>
  );
}
