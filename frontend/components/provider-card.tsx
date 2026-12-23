"use client";
import { useState } from "react";
import { api, errorText } from "@/lib/api";
import { ago } from "@/lib/format";
import type { Provider } from "@/lib/types";
import { Badge, Button, Field, Notice, useFeedback } from "./ui";

const where = { openai: ["platform.openai.com/api-keys", "https://platform.openai.com/api-keys"], anthropic: ["platform.claude.com", "https://platform.claude.com/settings/keys"] } as const;

/** base is "/providers" for the user's own keys, "/admin/providers" for the shared ones. */
export function ProviderCard({ p, base, onChange }: { p: Provider; base: string; onChange: () => void }) {
  const { ok, fail, confirm } = useFeedback();
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const admin = base.startsWith("/admin");
  const stored = p.masked !== null;
  const run = async (what: string, fn: () => Promise<unknown>) => { setBusy(what); setError(""); try { await fn(); onChange(); } catch (e) { setError(errorText(e)); } finally { setBusy(""); } };
  const save = () => run("save", async () => { await api(`${base}/${p.name}`, { method: "PUT", json: { key: key.trim() } }); setKey(""); setEditing(false); ok(`${p.label} accepted the key.`); });
  const test = () => run("test", async () => { const r = await api<{ ok: boolean; error?: string }>(`${base}/${p.name}/test`, { method: "POST" }); if (r.ok) ok(`${p.label} is working.`); else setError(r.error!); });
  const remove = async () => { if (await confirm({ title: `Remove the ${p.label} key?`, body: admin ? "Users without their own key fall back to the built-in analyser." : p.shared_available ? "The key shared by your administrator will be used instead." : "Without a key, videos are analysed by the built-in analyser.", action: "Remove key", danger: true })) { try { await api(`${base}/${p.name}`, { method: "DELETE" }); onChange(); } catch (e) { fail(e); } } };
  const [tone, state] = !p.configured ? (["neutral", "Not connected"] as const) : p.status === "error" ? (["bad", "Not working"] as const) : p.status === "ok" ? (["good", "Connected"] as const) : (["accent", "Key set, not tested"] as const);
  const form = !stored || editing;
  return (
    <section className="card p-5" aria-label={p.label}>
      <div className="flex items-center justify-between gap-3"><h3 className="text-lg font-semibold">{p.label}</h3><Badge tone={tone}>{state}</Badge></div>
      {p.configured && <p className="mt-1 text-sm text-muted">{p.source === "personal" ? `Your key ${p.masked}` : stored ? `Shared key ${p.masked}` : p.source === "environment" ? "Key from the server's environment" : "Key provided by your administrator"}{p.last_checked_at && `, checked ${ago(p.last_checked_at)}`}</p>}
      {p.last_error && !error && <div className="mt-3"><Notice tone="bad">{p.last_error}</Notice></div>}
      <div className="mt-4 space-y-4">
        {stored && !editing && (
          <Field label="Model">{(id) => <select id={id} className="field" disabled={!!busy} value={p.model} onChange={(e) => run("model", async () => { await api(`${base}/${p.name}`, { method: "PUT", json: { model: e.target.value } }); ok("Model changed."); })}>{[...new Set([p.model, ...p.models])].map((m) => <option key={m}>{m}</option>)}</select>}</Field>
        )}
        {form && <form onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-3"><Field label={p.configured && !stored ? "Use your own key instead" : "API key"} hint={<>Create one at <a className="text-accent-ink hover:underline" href={where[p.name][1]} target="_blank" rel="noreferrer">{where[p.name][0]}</a>. It&apos;s tested, then stored encrypted on the server.</>}>{(id) => <input id={id} type="password" autoComplete="off" spellCheck={false} className="field" value={key} onChange={(e) => setKey(e.target.value)} />}</Field><div className="flex gap-2"><Button type="submit" variant="primary" busy={busy === "save"} disabled={key.trim().length < 8}>Test and save</Button>{editing && <Button variant="ghost" onClick={() => { setEditing(false); setKey(""); setError(""); }}>Cancel</Button>}</div></form>}
        {error && <Notice tone="bad" title={busy ? undefined : "That didn't work"}>{error}</Notice>}
        {p.configured && !editing && <div className="flex flex-wrap gap-2"><Button size="sm" busy={busy === "test"} onClick={test}>Test connection</Button>{stored && <><Button size="sm" onClick={() => setEditing(true)}>Replace key</Button><Button size="sm" variant="ghost" onClick={remove}>Remove</Button></>}</div>}
      </div>
    </section>
  );
}
