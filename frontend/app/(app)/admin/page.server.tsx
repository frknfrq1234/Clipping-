"use client";
import { CircleAlert, CircleCheck, Info, Trash2 } from "lucide-react";
import { Suspense, useDeferredValue, useState } from "react";
import useSWR from "swr";
import { JobRow, serviceName } from "@/components/bits";
import { ProviderCard } from "@/components/provider-card";
import { useMe } from "@/components/shell";
import { Badge, Button, Empty, Field, LoadError, Modal, Notice, PageHeader, Segmented, Skeleton, Switch, Tabs, useFeedback } from "@/components/ui";
import { useTab } from "@/components/use-tab";
import { api, errorText, fetcher } from "@/lib/api";
import { ago, bytes, plural, when } from "@/lib/format";
import type { Job, Provider, User } from "@/lib/types";

const TABS = ["overview", "health", "users", "jobs", "logs", "integrations", "settings"] as const;
export default function AdminPage() {
  const { data: me } = useMe();
  if (me && me.role !== "admin") return <Empty title="Administrators only">Ask an administrator if you need access.</Empty>;
  return <Suspense><Admin /></Suspense>;
}
function Admin() {
  const [tab, setTab] = useTab(TABS);
  const Page = { overview: Overview, health: Health, users: Users, jobs: Jobs, logs: Logs, integrations: Integrations, settings: Settings }[tab];
  return (
    <>
      <PageHeader title="Admin" />
      <div className="mb-6"><Tabs label="Admin" value={tab} onChange={setTab} tabs={TABS.map((t) => ({ value: t, label: { overview: "Overview", health: "Health", users: "Users", jobs: "Jobs", logs: "Logs", integrations: "Integrations", settings: "Settings" }[t] }))} /></div>
      <Page />
    </>
  );
}
function useAdmin<T>(path: string, refreshInterval = 0) {
  const r = useSWR<T>("/admin/" + path, fetcher, { keepPreviousData: true, refreshInterval });
  return { ...r, wait: r.data ? null : r.error ? <LoadError error={r.error} retry={() => r.mutate()} /> : <Skeleton className="h-72" /> };
}

type OverviewData = { users: number; active_users: number; projects: number; clips: number; posts_confirmed: number; jobs: { queued: number; running: number; failed: number }; stored_bytes: number; errors_24h: number; daily: { date: string; projects: number; clips: number; ai_calls: number }[]; ai_usage: { provider: string; model: string; calls: number; input_tokens: number | null; output_tokens: number | null }[] };
function Overview() {
  const { data: d, wait } = useAdmin<OverviewData>("overview", 15000);
  const [metric, setMetric] = useState<"clips" | "projects" | "ai_calls">("clips");
  if (!d) return wait;
  const max = Math.max(1, ...d.daily.map((x) => x[metric]));
  const total = d.daily.reduce((n, x) => n + x[metric], 0);
  const stats = [["Users", d.users, `${d.active_users} active this week`], ["Videos", d.projects, ""], ["Exported clips", d.clips, ""], ["Stored", bytes(d.stored_bytes), ""], ["Jobs in progress", d.jobs.running, `${d.jobs.queued} waiting`], ["Failed jobs", d.jobs.failed, ""], ["Errors, last 24 h", d.errors_24h, ""], ["Posts confirmed", d.posts_confirmed, "by Buffer"]] as const;
  return (
    <div className="space-y-8">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-4">{stats.map(([l, v, h]) => <div key={l}><dt className="text-sm text-muted">{l}</dt><dd className="mt-0.5 text-2xl font-semibold tabular-nums">{v}</dd>{h && <p className="text-sm text-faint">{h}</p>}</div>)}</dl>
      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">Last 14 days</h2><Segmented label="Measure" value={metric} onChange={setMetric} options={[{ value: "clips", label: "Exports" }, { value: "projects", label: "Videos" }, { value: "ai_calls", label: "AI calls" }]} /></div>
        <div className="flex h-40 items-end gap-1.5" role="img" aria-label={`${total} in the last 14 days, at most ${max} in a day`}>{d.daily.map((x) => <div key={x.date} title={`${x.date}: ${x[metric]}`} className="flex h-full flex-1 flex-col justify-end"><span className="mb-1 text-center text-xs text-muted tabular-nums">{x[metric] || ""}</span><div className="rounded-t-md bg-accent" style={{ height: x[metric] ? `${(x[metric] / max) * 85}%` : 2, opacity: x[metric] ? 1 : 0.25 }} /></div>)}</div>
        <div className="mt-2 flex justify-between text-xs text-faint"><span>{d.daily[0].date}</span><span>Today</span></div>
      </section>
      <section><h2 className="mb-2 text-lg font-semibold">AI use, last 30 days</h2>
        {d.ai_usage.length ? <div className="overflow-x-auto"><table className="w-full min-w-md text-left text-[15px]"><thead className="text-sm text-muted"><tr>{["Model", "Requests", "Tokens in", "Tokens out"].map((h, i) => <th key={h} className={`py-2 font-medium ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead><tbody className="divide-y divide-line tabular-nums">{d.ai_usage.map((u) => <tr key={u.provider + u.model}><td className="py-2.5">{u.model}</td><td className="text-right">{u.calls}</td><td className="text-right">{(u.input_tokens ?? 0).toLocaleString()}</td><td className="text-right">{(u.output_tokens ?? 0).toLocaleString()}</td></tr>)}</tbody></table></div> : <p className="text-muted">No AI provider has been used yet.</p>}
      </section>
    </div>
  );
}

type HealthData = { version: string; environment: string; ok: boolean; checks: { name: string; ok: boolean; detail: string; optional?: boolean }[]; workers: { id: string; online: boolean; active_jobs: number; concurrency: number; last_seen_at: string; ffmpeg?: string; speech?: string | null }[] };
function Health() {
  const { data: d, wait, error } = useAdmin<HealthData>("health", 10000);
  if (!d) return wait;
  return (
    <div className="max-w-3xl space-y-8">
      {error ? <Notice tone="bad" title="The server stopped answering">{errorText(error)} What you see below may be out of date.</Notice> : <Notice tone={d.ok ? "good" : "bad"}>{d.ok ? "Everything needed to process videos is working." : "Something needed to process videos isn't working. See below."}</Notice>}
      <ul className="divide-y divide-line">{d.checks.map((c) => <li key={c.name} className="flex gap-3 py-3.5">{c.ok ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-good" aria-label="Working" /> : c.optional ? <Info className="mt-0.5 size-5 shrink-0 text-muted" aria-label="Optional" /> : <CircleAlert className="mt-0.5 size-5 shrink-0 text-bad" aria-label="Problem" />}<div className="min-w-0"><p className="font-medium">{c.name}</p><p className="text-sm break-words text-muted">{c.detail}</p></div></li>)}</ul>
      <section><h2 className="text-lg font-semibold">Workers</h2>{d.workers.length ? <ul className="divide-y divide-line">{d.workers.map((w) => <li key={w.id} className="flex items-center gap-3 py-3"><div className="min-w-0 flex-1"><p className="truncate">{w.id}</p><p className="text-sm text-muted">{w.active_jobs} of {w.concurrency} slots busy, seen {ago(w.last_seen_at)}{w.speech && `, ${w.speech}`}</p></div><Badge tone={w.online ? "good" : "neutral"}>{w.online ? "Online" : "Offline"}</Badge></li>)}</ul> : <p className="mt-1 text-muted">No worker has ever connected.</p>}</section>
      <p className="text-sm text-faint">Version {d.version}, {d.environment}</p>
    </div>
  );
}

type AdminUser = User & { is_active: boolean; last_login_at: string | null; quota_bytes: number | null; used_bytes: number; effective_quota: number; projects: number };
function Users() {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(50);
  const query = useDeferredValue(q);
  const { data, wait, mutate } = useAdmin<{ total: number; items: AdminUser[] }>(`users?limit=${limit}&q=${encodeURIComponent(query)}`);
  const [sel, setSel] = useState<AdminUser | null>(null);
  return (
    <div className="space-y-4">
      <input type="search" aria-label="Search users" className="field max-w-sm" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
      {!data ? wait : (
        <><p className="text-sm text-muted">{plural(data.total, "user")}</p>
          <ul className="divide-y divide-line">{data.items.map((u) => <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5"><div className="min-w-0 flex-1 basis-56"><p className="truncate font-medium">{u.name || u.email}</p><p className="truncate text-sm text-muted">{u.name && `${u.email}, `}{plural(u.projects, "video")}, {bytes(u.used_bytes)} of {bytes(u.effective_quota)}</p></div>{u.role === "admin" && <Badge tone="accent">Admin</Badge>}{!u.is_active && <Badge tone="bad">Disabled</Badge>}<Button size="sm" onClick={() => setSel(u)}>Manage</Button></li>)}</ul>
          {data.total > data.items.length && limit < 200 && <Button onClick={() => setLimit(200)}>Show more</Button>}</>
      )}
      <Modal open={!!sel} onClose={() => setSel(null)} title={sel?.name || sel?.email || ""} description={sel?.name ? sel.email : undefined}>{sel && <ManageUser key={sel.id} u={sel} onChange={() => mutate()} onClose={() => setSel(null)} />}</Modal>
    </div>
  );
}
function ManageUser({ u, onChange, onClose }: { u: AdminUser; onChange: () => void; onClose: () => void }) {
  const { data: me } = useMe();
  const { ok, confirm } = useFeedback();
  const [quota, setQuota] = useState(u.quota_bytes === null ? "" : String(Math.round((u.quota_bytes / 1024 ** 3) * 10) / 10));
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [state, setState] = useState({ role: u.role, is_active: u.is_active });
  const self = me?.id === u.id;
  const patch = async (json: Record<string, unknown>) => { setError(""); try { await api(`/admin/users/${u.id}`, { method: "PATCH", json }); ok("Saved."); onChange(); return true; } catch (e) { setError(errorText(e)); return false; } };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Joined {when(u.created_at)}{u.last_login_at && `, last signed in ${ago(u.last_login_at)}`}</p>
      <Switch label="Administrator" hint="Can manage users, settings and shared keys." checked={state.role === "admin"} disabled={self} onChange={async (v) => { const role = v ? "admin" as const : "user" as const; if (await patch({ role })) setState((s) => ({ ...s, role })); }} />
      <Switch label="Can sign in" hint="Turning this off signs them out everywhere." checked={state.is_active} disabled={self} onChange={async (is_active) => { if (await patch({ is_active })) setState((s) => ({ ...s, is_active })); }} />
      <Field label="Storage limit in GB" hint="Leave empty for the default.">{(id) => <div className="flex gap-2"><input id={id} type="number" min={0} step="any" className="field" value={quota} onChange={(e) => setQuota(e.target.value)} /><Button onClick={() => patch(quota === "" ? { use_default_quota: true } : { quota_gb: Number(quota) })}>Save</Button></div>}</Field>
      {link ? <div><p className="mb-1.5 text-sm font-medium">Password reset link, works for 2 hours</p><input aria-label="Reset link" readOnly className="field" value={link} onFocus={(e) => e.target.select()} /><p className="mt-1.5 text-sm text-muted">Send it to the user privately. Whoever opens it can set the password.</p></div> : <Button className="w-full" onClick={async () => { setError(""); try { setLink((await api<{ url: string }>(`/admin/users/${u.id}/reset-link`, { method: "POST" })).url); } catch (e) { setError(errorText(e)); } }}>Create password reset link</Button>}
      {error && <Notice tone="bad">{error}</Notice>}
      {!self && <Button variant="danger" className="w-full" onClick={async () => { if (!(await confirm({ title: `Delete ${u.email}?`, body: `Their ${plural(u.projects, "video")}, clips and settings are deleted for good.`, action: "Delete user", danger: true }))) return; try { await api(`/admin/users/${u.id}`, { method: "DELETE" }); ok("User deleted."); onChange(); onClose(); } catch (e) { setError(errorText(e)); } }}><Trash2 className="size-4" aria-hidden />Delete user</Button>}
    </div>
  );
}

function Jobs() {
  const [status, setStatus] = useState<"" | "active" | "failed">("");
  const { data, wait, mutate } = useAdmin<{ total: number; items: Job[] }>(`jobs?limit=100&status=${status}`, 5000);
  return <div className="space-y-4"><Segmented label="Filter jobs" className="max-w-sm" value={status} onChange={setStatus} options={[{ value: "", label: "All" }, { value: "active", label: "Running" }, { value: "failed", label: "Failed" }]} />{!data ? wait : data.items.length ? <ul className="divide-y divide-line">{data.items.map((j) => <JobRow key={j.id} job={j} basePath="/admin/jobs" canRetry={(j.status === "failed" || j.status === "cancelled") && j.type !== "publish"} onChange={() => mutate()} />)}</ul> : <Empty title="No jobs here" />}</div>;
}

type Log = { id: string; level: string; source: string; code: string; message: string; detail: string | null; job_id: string | null; request_id: string | null; created_at: string };
function Logs() {
  const [level, setLevel] = useState<"" | "error" | "warning" | "audit">("");
  const { data, wait } = useAdmin<{ total: number; items: Log[] }>(`logs?limit=100&level=${level}`, 15000);
  return (
    <div className="space-y-4">
      <Segmented label="Filter logs" className="max-w-md" value={level} onChange={setLevel} options={[{ value: "", label: "All" }, { value: "error", label: "Errors" }, { value: "warning", label: "Warnings" }, { value: "audit", label: "Changes" }]} />
      {!data ? wait : data.items.length ? <ul className="divide-y divide-line">{data.items.map((e) => <li key={e.id} className="py-3"><div className="flex items-start gap-3"><Badge tone={e.level === "error" ? "bad" : e.level === "warning" ? "warn" : "neutral"}>{e.level}</Badge><div className="min-w-0 flex-1"><p className="break-words">{e.message}</p><p className="mt-0.5 text-sm break-words text-muted">{[e.source, e.code, when(e.created_at), e.job_id && `job ${e.job_id.slice(0, 8)}`].filter(Boolean).join(" · ")}</p>{e.detail && <details className="mt-1.5"><summary className="min-h-9 py-1.5 text-sm text-accent-ink">Details</summary><pre className="mt-1 max-h-72 overflow-auto rounded-xl bg-raised p-3 text-xs leading-relaxed">{e.detail}</pre></details>}</div></div></li>)}</ul> : <Empty title="Nothing logged" />}
    </div>
  );
}

type SettingsData = { settings: Record<string, string | number | boolean>; secrets: Record<string, boolean>; youtube_importer_installed: boolean; buffer_redirect_uri: string };
type Num = [key: string, label: string, hint?: string];
function useSettings() {
  const r = useAdmin<SettingsData>("settings");
  const { ok } = useFeedback();
  const [draft, setDraft] = useState<Record<string, string | number | boolean>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await r.mutate(await api<SettingsData>("/admin/settings", { method: "PUT", json: draft }), { revalidate: false }); setDraft({}); ok("Settings saved."); } catch (x) { setError(errorText(x)); } finally { setBusy(false); }
  };
  const footer = <div className="space-y-3">{error && <Notice tone="bad">{error}</Notice>}<Button type="submit" variant="primary" busy={busy} disabled={!Object.keys(draft).length}>Save changes</Button></div>;
  return { ...r, value: (k: string) => draft[k] ?? r.data?.settings[k] ?? "", set: (k: string, v: string | number | boolean) => setDraft((d) => ({ ...d, [k]: v })), save, footer };
}

function Integrations() {
  const { data, wait, mutate } = useAdmin<{ providers: Provider[]; user_connections: { provider: string; status: string; count: number }[]; buffer_oauth: boolean }>("integrations");
  const s = useSettings();
  if (!data || !s.data) return wait ?? s.wait;
  return (
    <div className="space-y-9">
      <section><h2 className="text-lg font-semibold">Shared AI keys</h2><p className="mt-1 mb-4 max-w-prose text-sm text-muted">Used by everyone who hasn&apos;t added their own key. You pay for that use.</p><div className="grid items-start gap-4 md:grid-cols-2">{data.providers.map((p) => <ProviderCard key={p.name} p={p} base="/admin/providers" onChange={() => mutate()} />)}</div></section>
      <form onSubmit={async (e) => { await s.save(e); mutate(); }} className="max-w-xl space-y-5">
        <div><h2 className="text-lg font-semibold">Sign in with Buffer</h2><p className="mt-1 text-sm text-muted">Optional. Without it, users connect with their own Buffer API key.</p></div>
        <Field label="Buffer client ID">{(id) => <input id={id} className="field" autoComplete="off" value={String(s.value("buffer_client_id"))} onChange={(e) => s.set("buffer_client_id", e.target.value)} />}</Field>
        <Secret s={s} k="buffer_client_secret" label="Buffer client secret" />
        <Field label="Redirect address to register with Buffer">{(id) => <input id={id} readOnly className="field" value={s.data!.buffer_redirect_uri} onFocus={(e) => e.target.select()} />}</Field>
        <div className="border-t border-line pt-5"><h2 className="text-lg font-semibold">YouTube</h2><p className="mt-1 text-sm text-muted">With a YouTube Data API key, link previews also show the video&apos;s length.</p></div>
        <Secret s={s} k="youtube_api_key" label="YouTube Data API key" />
        {s.footer}
      </form>
      <section><h2 className="text-lg font-semibold">User connections</h2>{data.user_connections.length ? <ul className="mt-2 max-w-xl divide-y divide-line">{data.user_connections.map((c) => <li key={c.provider + c.status} className="flex justify-between py-2.5"><span>{({ openai: "OpenAI", anthropic: "Claude", buffer: "Buffer" })[c.provider] ?? serviceName(c.provider)}</span><span className={c.status === "error" ? "text-bad" : "text-muted"}>{plural(c.count, "user")}, {c.status === "ok" ? "working" : c.status === "error" ? "not working" : c.status}</span></li>)}</ul> : <p className="mt-1 text-muted">Nobody has connected their own accounts yet.</p>}</section>
    </div>
  );
}
function Secret({ s, k, label }: { s: ReturnType<typeof useSettings>; k: string; label: string }) {
  const saved = s.data!.secrets[k];
  const v = s.value(k);
  return <Field label={label} hint={saved && v === "" ? "A value is stored. Type a new one to replace it." : undefined}>{(id) => <input id={id} type="password" autoComplete="off" className="field" placeholder={saved ? "••••••••" : ""} value={String(v)} onChange={(e) => s.set(k, e.target.value)} />}</Field>;
}

function Settings() {
  const s = useSettings();
  if (!s.data) return s.wait;
  const num = ([k, label, hint]: Num) => <Field key={k} label={label} hint={hint}>{(id) => <input id={id} type="number" step="any" className="field" required value={String(s.value(k))} onChange={(e) => s.set(k, e.target.value === "" ? "" : Number(e.target.value))} />}</Field>;
  const text = ([k, label, hint]: Num) => <Field key={k} label={label} hint={hint}>{(id) => <input id={id} className="field" autoComplete="off" spellCheck={false} value={String(s.value(k))} onChange={(e) => s.set(k, e.target.value)} />}</Field>;
  const head = (t: string) => <h2 className="text-lg font-semibold">{t}</h2>;
  return (
    <form onSubmit={s.save} className="max-w-2xl space-y-9">
      <section className="space-y-4">{head("Accounts and limits")}<Switch label="Anyone can create an account" checked={!!s.value("registration_enabled")} onChange={(v) => s.set("registration_enabled", v)} /><div className="grid gap-4 sm:grid-cols-2">{([["default_quota_gb", "Storage per user, GB"], ["max_upload_mb", "Largest upload, MB"], ["max_duration_minutes", "Longest video, minutes"], ["max_clips_per_project", "Most clips per analysis"], ["retention_days", "Delete original videos after, days", "0 keeps them. Clips stay, but can't be exported again."]] as Num[]).map(num)}</div></section>
      <section className="space-y-4">{head("Transcription")}
        <Field label="Speech recognition" hint={s.value("transcription_engine") === "openai" ? "Uses the shared OpenAI key, or the user's own. OpenAI is retiring word-level timing on 26 February 2027, so switch to local before then." : "Runs on your worker. Free and private."}>{(id) => <select id={id} className="field" value={String(s.value("transcription_engine"))} onChange={(e) => s.set("transcription_engine", e.target.value)}><option value="local">Whisper on this server</option><option value="openai">OpenAI</option></select>}</Field>
        {text(["whisper_model", "Whisper model", "tiny, base, small, medium, large-v3-turbo, or a folder on the worker. Larger is more accurate and slower."])}</section>
      <section className="space-y-4">{head("AI models")}<div className="grid gap-4 sm:grid-cols-2">{text(["openai_model", "Default OpenAI model"])}{text(["anthropic_model", "Default Claude model"])}</div></section>
      <section className="space-y-4">{head("Export quality")}<div className="grid gap-4 sm:grid-cols-3">{num(["render_crf", "Quality (CRF)", "14 is best, 32 is smallest"])}<Field label="Encoding speed" hint="Slower makes smaller files">{(id) => <select id={id} className="field" value={String(s.value("render_preset"))} onChange={(e) => s.set("render_preset", e.target.value)}>{["ultrafast", "veryfast", "faster", "fast", "medium", "slow"].map((x) => <option key={x}>{x}</option>)}</select>}</Field>{num(["render_max_fps", "Most frames per second"])}</div></section>
      <section className="space-y-3">{head("YouTube import")}<Switch label="Fetch videos from YouTube links" disabled={!s.data.youtube_importer_installed} checked={!!s.value("youtube_import_enabled")} onChange={(v) => s.set("youtube_import_enabled", v)} hint={s.data.youtube_importer_installed ? undefined : "The optional importer isn't installed on this server. See docs/YOUTUBE.md."} />
        <Notice tone="warn">YouTube&apos;s terms forbid downloading without its permission, even for your own videos. Turn this on only if you have that permission. Otherwise users attach their original file.</Notice></section>
      {s.footer}
    </form>
  );
}
