"use client";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { PostRow } from "@/components/posts";
import { Button, Empty, LinkButton, LoadError, Notice, PageHeader, Skeleton, useFeedback } from "@/components/ui";
import { api, fetcher } from "@/lib/api";
import type { Buffer, Post } from "@/lib/types";

export default function PostsPage() {
  const { fail, ok } = useFeedback();
  const [busy, setBusy] = useState(false);
  const { data, error, mutate } = useSWR<Post[]>("/posts", fetcher, { refreshInterval: (d) => (d?.some((p) => p.job) ? 2000 : 60000) });
  const { data: b } = useSWR<Buffer>("/buffer", fetcher);
  const refresh = async () => { setBusy(true); try { await mutate(await api<Post[]>("/posts/refresh", { method: "POST" }), { revalidate: false }); ok("Checked with Buffer."); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <>
      <PageHeader title="Posts" action={!!data?.length && b?.connected && <Button onClick={refresh} busy={busy}>{!busy && <RefreshCw className="size-4" aria-hidden />}Check with Buffer</Button>}>Clips you sent to Buffer, with the status Buffer last reported.</PageHeader>
      {b && !b.connected && <div className="mb-5"><Notice tone={b.last_error ? "bad" : "info"} action={<LinkButton size="sm" href="/settings?tab=buffer">{b.last_error ? "Reconnect" : "Connect Buffer"}</LinkButton>}>{b.last_error ?? "Buffer isn't connected yet."}</Notice></div>}
      {error && !data ? <LoadError error={error} retry={() => mutate()} /> : !data ? <Skeleton className="h-64" /> : data.length ? <ul className="divide-y divide-line">{data.map((p) => <PostRow key={p.id} post={p} showClip onChange={() => mutate()} />)}</ul> : <Empty title="Nothing sent yet" action={<LinkButton href="/clips">Open your clips</LinkButton>}>Open an exported clip and go to its Post tab to add it to your Buffer queue.</Empty>}
    </>
  );
}
