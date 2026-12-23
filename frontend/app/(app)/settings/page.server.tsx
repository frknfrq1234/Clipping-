"use client";
import { Copy, Trash2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { Password } from "@/components/auth-form";
import { ServiceIcon, serviceName } from "@/components/bits";
import { ProviderCard } from "@/components/provider-card";
import { useMe } from "@/components/shell";
import { Badge, Button, Field, IconButton, LoadError, Modal, Notice, PageHeader, Skeleton, Slider, Switch, Tabs, useFeedback } from "@/components/ui";
import { useTab } from "@/components/use-tab";
import { api, errorText, fetcher } from "@/lib/api";
import { ago } from "@/lib/format";
import type { Buffer, Provider, User } from "@/lib/types";

const TABS = ["ai", "buffer", "assistants", "account"] as const;
export default function SettingsPage() {
  return <Suspense><Settings /></Suspense>;
}
function Settings() {
  const [tab, setTab] = useTab(TABS);
  return (
    <>
      <PageHeader title="Settings" />
      <div className="mb-6"><Tabs label="Settings" value={tab} onChange={setTab} tabs={[{ value: "ai", label: "AI" }, { value: "buffer", label: "Buffer" }, { value: "assistants", label: "ChatGPT & MCP" }, { value: "account", label: "Account" }]} /></div>
      {tab === "ai" && <Ai />}{tab === "buffer" && <BufferTab />}{tab === "assistants" && <Assistants />}{tab === "account" && <Account />}
    </>
  );
}

function Ai() {
  const { data, error, mutate } = useSWR<{ preference: string; providers: Provider[] }>("/providers", fetcher);
  const { mutate: me } = useMe();
  const { fail, ok } = useFeedback();
  if (error && !data) return <LoadError error={error} retry={() => mutate()} />;
  if (!data) return <Skeleton className="h-80" />;
  const has = (n: string) => data.providers.some((p) => p.name === n && p.configured);
  const missing = (data.preference === "both" && !(has("openai") && has("anthropic"))) || (["openai", "anthropic"].includes(data.preference) && !has(data.preference));
  const prefer = async (ai_preference: string) => { try { await api("/auth/me", { method: "PATCH", json: { ai_preference } }); ok("Saved."); mutate(); me(); } catch (e) { fail(e); } };
  return (
    <div className="space-y-6">
      <div className="max-w-md"><Field label="Analyse videos with" hint={missing ? <span className="text-warn">That provider isn&apos;t connected, so analysis uses what is available and says so.</span> : "You can choose differently for each video."}>{(id) => <select id={id} className="field" value={data.preference} onChange={(e) => prefer(e.target.value)}><option value="auto">Whatever is connected</option><option value="openai">OpenAI</option><option value="anthropic">Claude</option><option value="both">OpenAI and Claude, results combined</option><option value="builtin">Built-in analyser, no AI service</option></select>}</Field></div>
      <div className="grid items-start gap-4 md:grid-cols-2">{data.providers.map((p) => <ProviderCard key={p.name} p={p} base="/providers" onChange={() => mutate()} />)}</div>
      <p className="max-w-prose text-sm text-muted">Transcripts are sent to the provider you choose, never the video itself. The provider bills you for what you use.</p>
    </div>
  );
}

function BufferTab() {
  const q = useSearchParams();
  const { data: b, error, mutate } = useSWR<Buffer>("/buffer", fetcher);
  const { ok, fail, confirm } = useFeedback();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState(q.get("buffer_error") ?? "");
  const run = async (what: string, fn: () => Promise<unknown>) => { setBusy(what); setErr(""); try { await fn(); mutate(); } catch (e) { setErr(errorText(e)); mutate(); } finally { setBusy(""); } };
  if (error && !b) return <LoadError error={error} retry={() => mutate()} />;
  if (!b) return <Skeleton className="h-64" />;
  const linked = !!b.kind;
  return (
    <div className="max-w-2xl space-y-6">
      {err && <Notice tone="bad" title="Buffer reported a problem">{err}</Notice>}
      {b.last_error && !err && <Notice tone="bad" title="The connection stopped working">{b.last_error}</Notice>}
      {q.get("buffer_connected") && b.connected && <Notice tone="good">Buffer is connected.</Notice>}
      {linked && (
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">{b.email ?? "Buffer account"}</h2><p className="text-sm text-muted">{b.kind === "oauth" ? "Signed in with Buffer" : `API key ${b.masked}`}{b.last_checked_at && `, checked ${ago(b.last_checked_at)}`}</p></div>
            <div className="flex gap-2"><Button size="sm" busy={busy === "refresh"} onClick={() => run("refresh", async () => { await api("/buffer/refresh", { method: "POST" }); ok("Channels updated."); })}>Refresh channels</Button><Button size="sm" variant="ghost" onClick={async () => { if (await confirm({ title: "Disconnect Buffer?", body: "Posts already in your Buffer queue still go out.", action: "Disconnect", danger: true })) { try { await api("/buffer", { method: "DELETE" }); mutate(); } catch (e) { fail(e); } } }}>Disconnect</Button></div></div>
          <ul className="mt-4 divide-y divide-line">{b.channels.map((c) => <li key={c.id} className="flex items-center gap-3 py-3"><ServiceIcon service={c.service} className="text-muted" /><div className="min-w-0 flex-1"><p className="truncate">{c.name}</p><p className="text-sm text-muted">{serviceName(c.service)}{c.scheduling.length === 1 && c.scheduling[0] === "notification" && ", reminders only"}</p></div>{!c.supported ? <Badge>Not for clips</Badge> : c.disconnected ? <Badge tone="bad">Reconnect in Buffer</Badge> : c.locked ? <Badge tone="warn">Locked</Badge> : c.queue_paused ? <Badge tone="warn">Queue paused</Badge> : <Badge tone="good">Ready</Badge>}</li>)}</ul>
          {!b.channels.length && <p className="mt-4 text-muted">No channels yet. Connect Instagram or YouTube in Buffer, then refresh.</p>}
        </section>
      )}
      {(!linked || !b.connected) && (
        <section className="space-y-5">
          {!linked && <p className="max-w-prose text-muted">Queue finished clips for YouTube, Instagram, Facebook and TikTok through your Buffer account. Nothing is sent until you choose a clip and press the button.</p>}
          {b.oauth_available && <Button variant="primary" busy={busy === "oauth"} onClick={() => run("oauth", async () => { location.assign((await api<{ url: string }>("/buffer/oauth", { method: "POST" })).url); })}>Sign in with Buffer</Button>}
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run("key", async () => { await api("/buffer", { method: "PUT", json: { key } }); setKey(""); ok("Buffer is connected."); }); }}>
            <Field label={b.oauth_available ? "Or use an API key" : "Buffer API key"} hint={<>In Buffer, open <a className="text-accent-ink hover:underline" href="https://publish.buffer.com/settings/api" target="_blank" rel="noreferrer">Settings, API</a> and create a key. Keys made before 3 December 2026 can&apos;t upload video, so create a new one.</>}>{(id) => <input id={id} type="password" autoComplete="off" className="field" value={key} onChange={(e) => setKey(e.target.value)} />}</Field>
            <Button type="submit" variant={b.oauth_available ? "secondary" : "primary"} busy={busy === "key"} disabled={key.trim().length < 8}>Connect</Button>
          </form>
        </section>
      )}
    </div>
  );
}

type Mcp = { url: string; public_https: boolean; scopes: Record<string, string>; tokens: { id: string; name: string; prefix: string; scopes: string[]; created_at: string; last_used_at: string | null; expires_at: string | null }[]; grants: { id: string; client: string; scopes: string[]; created_at: string; last_used_at: string | null }[] };
function CopyBox({ value }: { value: string }) {
  const { ok, fail } = useFeedback();
  return <div className="flex items-center gap-1 rounded-xl border border-line bg-raised pl-3.5"><code className="min-w-0 flex-1 truncate text-sm select-all">{value}</code><IconButton label="Copy" className="size-11" onClick={async () => { try { await navigator.clipboard.writeText(value); ok("Copied."); } catch { fail(new Error("Your browser blocked copying. Select the text instead.")); } }}><Copy className="size-4" /></IconButton></div>;
}
function Assistants() {
  const { data, error, mutate } = useSWR<Mcp>("/mcp", fetcher);
  const { fail, ok, confirm } = useFeedback();
  const [open, setOpen] = useState(false);
  if (error && !data) return <LoadError error={error} retry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  const access = (s: string[]) => (s.includes("clips:write") ? "Can view and create clips" : "Can view only");
  const drop = async (path: string, name: string) => { if (!(await confirm({ title: `Disconnect ${name}?`, body: "It loses access right away.", action: "Disconnect", danger: true }))) return; try { await api(path, { method: "DELETE" }); ok("Disconnected."); mutate(); } catch (e) { fail(e); } };
  return (
    <div className="max-w-2xl space-y-8">
      <section className="space-y-4">
        <p className="max-w-prose text-muted">Let ChatGPT, Claude or another assistant find moments, cut clips and write captions in your account. Assistants can&apos;t publish: only you can send a clip to Buffer, from this app.</p>
        <div><p className="mb-1.5 text-sm font-medium">Server address</p><CopyBox value={data.url} /></div>
        {!data.public_https && <Notice tone="warn" title="ChatGPT can't reach this address">It needs a public HTTPS address. Your administrator can set one with APP_URL. Assistants on this computer can still connect with a token.</Notice>}
        <ol className="list-decimal space-y-1.5 pl-5 leading-relaxed text-muted marker:text-faint"><li>In ChatGPT, open Plugins and choose to add a custom MCP server.</li><li>Paste the server address and keep OAuth as the sign-in method.</li><li>You&apos;re sent back here to approve the connection.</li></ol>
      </section>
      {data.grants.length > 0 && <section><h2 className="text-lg font-semibold">Connected apps</h2><ul className="divide-y divide-line">{data.grants.map((g) => <li key={g.id} className="flex items-center gap-3 py-3"><div className="min-w-0 flex-1"><p className="truncate">{g.client}</p><p className="text-sm text-muted">{access(g.scopes)}, {g.last_used_at ? `used ${ago(g.last_used_at)}` : "not used yet"}</p></div><IconButton label={`Disconnect ${g.client}`} onClick={() => drop(`/mcp/grants/${g.id}`, g.client)}><Trash2 className="size-4" /></IconButton></li>)}</ul></section>}
      <section>
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Access tokens</h2><Button size="sm" onClick={() => setOpen(true)}>Create token</Button></div>
        <p className="mt-1 text-sm text-muted">For assistants that take a bearer token instead of a sign-in.</p>
        <ul className="mt-2 divide-y divide-line">{data.tokens.map((t) => { const old = t.expires_at && new Date(t.expires_at) < new Date(); return <li key={t.id} className="flex items-center gap-3 py-3"><div className="min-w-0 flex-1"><p className="truncate">{t.name} <code className="text-sm text-faint">{t.prefix}…</code></p><p className="text-sm text-muted">{access(t.scopes)}, {t.last_used_at ? `used ${ago(t.last_used_at)}` : "not used yet"}{t.expires_at && !old && `, until ${new Date(t.expires_at).toLocaleDateString()}`}</p></div>{old && <Badge tone="bad">Expired</Badge>}<IconButton label={`Delete ${t.name}`} onClick={() => drop(`/mcp/tokens/${t.id}`, t.name)}><Trash2 className="size-4" /></IconButton></li>; })}</ul>
      </section>
      <Modal open={open} onClose={() => { setOpen(false); mutate(); }} title="Create an access token"><NewToken url={data.url} /></Modal>
    </div>
  );
}
function NewToken({ url }: { url: string }) {
  const [name, setName] = useState("");
  const [write, setWrite] = useState(true);
  const [days, setDays] = useState("90");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (token) return <div className="space-y-4"><Notice tone="warn">Copy it now. It isn&apos;t shown again.</Notice><CopyBox value={token} /><div><p className="mb-1.5 text-sm font-medium">To add it to Claude Code</p><CopyBox value={`claude mcp add --transport http viralclip ${url} --header "Authorization: Bearer ${token}"`} /></div></div>;
  return (
    <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(""); try { setToken((await api<{ token: string }>("/mcp/tokens", { json: { name, write, days: days ? Number(days) : null } })).token); } catch (x) { setError(errorText(x)); } finally { setBusy(false); } }}>
      <Field label="Name">{(id) => <input id={id} className="field" required maxLength={80} placeholder="Claude on my laptop" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Switch label="Can create and change clips" hint="Off means it can only look." checked={write} onChange={setWrite} />
      <Field label="Works for">{(id) => <select id={id} className="field" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">30 days</option><option value="90">90 days</option><option value="365">1 year</option><option value="">Until I delete it</option></select>}</Field>
      {error && <Notice tone="bad">{error}</Notice>}
      <Button type="submit" variant="primary" className="w-full" busy={busy}>Create token</Button>
    </form>
  );
}

function Account() {
  const { data: me } = useMe();
  return me ? <div className="max-w-md space-y-10"><Profile me={me} /><ChangePassword /><Sessions /></div> : null;
}
function Profile({ me }: { me: User }) {
  const { mutate } = useMe();
  const { ok, fail } = useFeedback();
  const [name, setName] = useState(me.name);
  const [len, setLen] = useState(me.default_duration);
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await mutate(await api<User>("/auth/me", { method: "PATCH", json: { name: name.trim(), default_duration: len } }), { revalidate: false }); ok("Saved."); } catch (x) { fail(x); } finally { setBusy(false); } }}>
      <h2 className="text-lg font-semibold">Profile</h2>
      <p className="text-muted">{me.email}</p>
      <Field label="Name">{(id) => <input id={id} className="field" maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Slider label="Usual clip length" value={len} min={10} max={180} step={5} format={(v) => `${v} seconds`} onChange={setLen} />
      <Button type="submit" busy={busy} disabled={name.trim() === me.name && len === me.default_duration}>Save</Button>
    </form>
  );
}
function ChangePassword() {
  const { ok } = useFeedback();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(""); try { await api("/auth/password", { json: { current, new: next } }); setCurrent(""); setNext(""); ok("Password changed. Other devices were signed out."); } catch (x) { setError(errorText(x)); } finally { setBusy(false); } }}>
      <h2 className="text-lg font-semibold">Password</h2>
      <Password label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" /><Password label="New password" hint="At least 10 characters." value={next} onChange={setNext} autoComplete="new-password" />
      {error && <Notice tone="bad">{error}</Notice>}
      <Button type="submit" busy={busy}>Change password</Button>
    </form>
  );
}
const device = (ua: string | null) => { const b = /Edg\//.test(ua ?? "") ? "Edge" : /OPR\//.test(ua ?? "") ? "Opera" : /Firefox\//.test(ua ?? "") ? "Firefox" : /Chrome\//.test(ua ?? "") ? "Chrome" : /Safari\//.test(ua ?? "") ? "Safari" : "Unknown browser"; const o = /Android/.test(ua ?? "") ? "Android" : /iPhone|iPad/.test(ua ?? "") ? "iOS" : /Windows/.test(ua ?? "") ? "Windows" : /Mac OS/.test(ua ?? "") ? "Mac" : /Linux/.test(ua ?? "") ? "Linux" : ""; return o ? `${b} on ${o}` : b; };
function Sessions() {
  const { data, mutate } = useSWR<{ id: string; user_agent: string | null; ip: string | null; last_seen_at: string; current: boolean }[]>("/auth/sessions", fetcher);
  const { ok, fail } = useFeedback();
  return (
    <section><h2 className="text-lg font-semibold">Where you&apos;re signed in</h2>
      <ul className="mt-2 divide-y divide-line">{data?.map((s) => <li key={s.id} className="flex items-center gap-3 py-3"><div className="min-w-0 flex-1"><p>{device(s.user_agent)}</p><p className="text-sm text-muted">{[s.ip, ago(s.last_seen_at)].filter(Boolean).join(", ")}</p></div>{s.current ? <Badge tone="good">This device</Badge> : <Button size="sm" onClick={async () => { try { await api(`/auth/sessions/${s.id}`, { method: "DELETE" }); ok("Signed out there."); mutate(); } catch (e) { fail(e); } }}>Sign out</Button>}</li>)}</ul>
    </section>
  );
}
