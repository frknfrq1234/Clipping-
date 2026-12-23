"use client";
import { ArrowUp, Check, Scissors } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/api";
import { clock } from "@/lib/format";
import type { ChatMessage, Clip } from "@/lib/types";
import { Button, IconButton, LoadError, Notice, Skeleton, useFeedback } from "./ui";

const starters = ["Which moment would hook a new viewer fastest?", "Suggest three clips under 30 seconds, with timestamps", "Write a funnier title for each of my clips"];

export function Assistant({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  const { data, error, mutate } = useSWR<{ available: string[]; messages: ChatMessage[] }>(`/projects/${projectId}/chat`, fetcher, { revalidateOnFocus: false });
  const { fail, ok, confirm } = useFeedback();
  const [text, setText] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [provider, setProvider] = useState("");
  const [applied, setApplied] = useState<Set<string>>(new Set());
  const end = useRef<HTMLDivElement>(null);
  const count = data?.messages.length;
  useEffect(() => { if (count || asking) end.current?.scrollIntoView({ block: "nearest" }); }, [count, asking]);
  if (error && !data) return <LoadError error={error} retry={() => mutate()} />;
  if (!data) return <Skeleton className="h-64" />;
  if (!data.available.length) return <Notice title="The assistant needs an AI provider" action={<Link href="/settings?tab=ai" className="self-center text-accent-ink hover:underline">Open settings</Link>}>Add an OpenAI or Claude key. The assistant then reads this video&apos;s transcript to suggest moments, titles and captions.</Notice>;

  const send = async (message: string) => {
    if (!message.trim() || asking) return;
    setAsking(message); setText("");
    try {
      const added = await api<ChatMessage[]>(`/projects/${projectId}/chat`, { json: { message, provider: provider || null } });
      await mutate({ ...data, messages: [...data.messages, ...added] }, { revalidate: false });
    } catch (e) { fail(e); setText(message); } finally { setAsking(null); }
  };
  const apply = async (key: string, run: () => Promise<unknown>, done: string) => {
    try { await run(); setApplied((s) => new Set(s).add(key)); ok(done); onChange(); } catch (e) { fail(e); }
  };
  const editBody = (e: NonNullable<ChatMessage["copy_edits"]>[number]) => (e.field === "title" ? { title: e.value, social: { title: e.value.slice(0, 100) } } : { social: { [e.field]: e.field === "hashtags" ? e.value.split(/[\s,]+/).filter(Boolean) : e.value } });

  return (
    <div className="card flex flex-col">
      <div className="max-h-[60dvh] min-h-52 space-y-5 overflow-y-auto p-4 sm:p-5">
        {!data.messages.length && !asking && <div className="space-y-2"><p className="mb-3 text-muted">Ask about this video. Suggestions only change your clips when you apply them.</p>{starters.map((s) => <button key={s} type="button" onClick={() => send(s)} className="block w-full rounded-xl border border-line px-4 py-3 text-left text-[15px] transition-colors hover:border-line-strong hover:bg-raised">{s}</button>)}</div>}
        {data.messages.map((m) => m.role === "user" ? <p key={m.id} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 whitespace-pre-wrap">{m.content}</p> : (
          <div key={m.id} className="max-w-[92%] space-y-3">
            <p className="leading-relaxed whitespace-pre-wrap">{m.content}</p>
            {m.clip_ideas?.map((c, i) => { const k = `${m.id}c${i}`; return (
              <div key={k} className="rounded-xl border border-line p-3.5"><p className="font-medium">{c.title}</p><p className="mt-0.5 text-sm text-muted tabular-nums">{clock(c.start)} to {clock(c.end)}, {Math.round(c.end - c.start)}s</p><p className="mt-1.5 text-sm text-muted">{c.reason}</p>
                <Button size="sm" className="mt-3" disabled={applied.has(k)} onClick={() => apply(k, () => api<Clip>(`/projects/${projectId}/clips`, { json: { start: c.start, end: c.end, title: c.title, reason: c.reason, origin: "assistant" } }), "Clip created. It's being exported.")}>{applied.has(k) ? <Check className="size-4" /> : <Scissors className="size-4" />}{applied.has(k) ? "Created" : "Create clip"}</Button></div>); })}
            {m.copy_edits?.map((e, i) => { const k = `${m.id}e${i}`; return (
              <div key={k} className="rounded-xl border border-line p-3.5"><p className="text-sm text-muted">New {e.field} for “{e.clip_title}”</p><p className="mt-1 whitespace-pre-wrap">{e.value}</p>
                <Button size="sm" className="mt-3" disabled={applied.has(k)} onClick={() => apply(k, () => api(`/clips/${e.clip_id}`, { method: "PATCH", json: editBody(e) }), "Updated.")}>{applied.has(k) && <Check className="size-4" />}{applied.has(k) ? "Applied" : "Apply"}</Button></div>); })}
          </div>
        ))}
        {asking && <><p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 whitespace-pre-wrap">{asking}</p><p role="status" className="animate-pulse text-muted">Reading the transcript…</p></>}
        <div ref={end} />
      </div>
      <form className="flex items-end gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <textarea aria-label="Message" rows={1} className="field max-h-40 resize-none [field-sizing:content]" placeholder="Ask about this video" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(pointer: fine)").matches) { e.preventDefault(); send(text); } }} />
        <IconButton type="submit" label="Send" disabled={!text.trim() || !!asking} className="size-11 bg-accent text-white hover:bg-accent-hover hover:text-white"><ArrowUp className="size-5" /></IconButton>
      </form>
      {(data.available.length > 1 || data.messages.length > 0) && <div className="flex items-center justify-between px-4 pb-3 text-sm text-muted">
        {data.available.length > 1 ? <label className="flex items-center gap-2">Answer with<select className="rounded-lg bg-raised px-2 py-1.5 text-ink" value={provider} onChange={(e) => setProvider(e.target.value)}><option value="">My default</option><option value="openai">OpenAI</option><option value="anthropic">Claude</option></select></label> : <span />}
        {data.messages.length > 0 && <button type="button" className="min-h-9 hover:text-ink" onClick={async () => { if (!(await confirm({ title: "Clear this conversation?", body: "Clips you created from it are kept.", action: "Clear", danger: true }))) return; try { await api(`/projects/${projectId}/chat`, { method: "DELETE" }); mutate(); } catch (e) { fail(e); } }}>Clear conversation</button>}
      </div>}
    </div>
  );
}
