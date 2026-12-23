"use client";
import { Check } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { Logo } from "@/components/bits";
import { Button, LinkButton, Notice, Skeleton } from "@/components/ui";
import { api, errorText, fetcher } from "@/lib/api";

type Request = { client: string; redirect_host: string; scopes: { id: string; label: string }[]; email: string };
export default function ConsentPage() {
  return <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-12"><Logo className="mb-6 size-10" /><Suspense><Consent /></Suspense></main>;
}
function Consent() {
  const id = useSearchParams().get("request") ?? "";
  const { data, error } = useSWR<Request>(id ? `/oauth/consent/${encodeURIComponent(id)}` : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [busy, setBusy] = useState<"yes" | "no" | "">("");
  const [problem, setProblem] = useState("");
  const decide = async (approve: boolean) => {
    setBusy(approve ? "yes" : "no"); setProblem("");
    try { location.assign((await api<{ redirect: string }>(`/oauth/consent/${encodeURIComponent(id)}`, { json: { approve } })).redirect); } catch (e) { setProblem(errorText(e)); setBusy(""); }
  };
  if (!id || error) return <><h1 className="text-2xl font-semibold">This connection can&apos;t be completed</h1><p className="mt-2 text-muted">{error ? errorText(error) : "The link is incomplete. Start again from the app you were connecting."}</p><LinkButton href="/" className="mt-6 self-start">Go to dashboard</LinkButton></>;
  if (!data) return <Skeleton className="h-72" />;
  return (
    <div className="space-y-5">
      <div><h1 className="text-2xl font-semibold tracking-tight break-words">Connect {data.client}?</h1><p className="mt-1.5 text-muted">Signed in as {data.email}. You&apos;ll return to <span className="break-all text-ink">{data.redirect_host}</span>.</p></div>
      <div className="card p-5"><p className="font-medium">It will be able to</p><ul className="mt-3 space-y-2.5">{data.scopes.map((s) => <li key={s.id} className="flex gap-3"><Check className="mt-1 size-4 shrink-0 text-good" aria-hidden />{s.label}</li>)}</ul><p className="mt-4 border-t border-line pt-4 text-sm text-muted">It can&apos;t publish anything or see your passwords and API keys. The name above was chosen by the app, so check that the address is one you trust. You can disconnect it in Settings.</p></div>
      {problem && <Notice tone="bad">{problem}</Notice>}
      <div className="flex gap-2"><Button className="flex-1" busy={busy === "no"} disabled={!!busy} onClick={() => decide(false)}>Don&apos;t connect</Button><Button variant="primary" className="flex-1" busy={busy === "yes"} disabled={!!busy} onClick={() => decide(true)}>Connect</Button></div>
    </div>
  );
}
