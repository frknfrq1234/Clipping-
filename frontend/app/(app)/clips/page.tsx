"use client";
import { useState } from "react";
import useSWR from "swr";
import { ClipCard } from "@/components/clip-card";
import { Button, Empty, LinkButton, LoadError, PageHeader, Segmented, Skeleton } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { Clip } from "@/lib/types";

export default function ClipsPage() {
  const [status, setStatus] = useState<"" | "ready" | "draft" | "failed">("");
  const [limit, setLimit] = useState(30);
  const { data, error, mutate } = useSWR<Clip[]>(`/clips?limit=${limit}&status=${status}`, fetcher, { keepPreviousData: true, refreshInterval: (d) => (d?.some((c) => c.job) ? 2500 : 0) });
  return (
    <>
      <PageHeader title="Clips" />
      <Segmented label="Filter clips" className="mb-5 max-w-md" value={status} onChange={setStatus} options={[{ value: "", label: "All" }, { value: "ready", label: "Exported" }, { value: "draft", label: "Drafts" }, { value: "failed", label: "Failed" }]} />
      {error && !data ? <LoadError error={error} retry={() => mutate()} /> : !data ? <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-56" /><Skeleton className="h-56" /></div>
        : data.length ? <><div className="grid gap-4 md:grid-cols-2">{data.map((c) => <ClipCard key={c.id} clip={c} onChange={() => mutate()} />)}</div>{data.length >= limit && limit < 200 && <div className="mt-6 text-center"><Button onClick={() => setLimit(Math.min(200, limit + 30))}>Show more</Button></div>}</>
        : status ? <Empty title="No clips here">Choose another filter to see the rest.</Empty> : <Empty title="No clips yet" action={<LinkButton href="/new" variant="primary">New video</LinkButton>}>Clips appear here once a video has been analysed.</Empty>}
    </>
  );
}
