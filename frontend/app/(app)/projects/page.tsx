"use client";
import { Search } from "lucide-react";
import { useDeferredValue, useState } from "react";
import useSWR from "swr";
import { ProjectCard } from "@/components/bits";
import { Button, Empty, LinkButton, LoadError, PageHeader, Skeleton, cx } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { Project } from "@/lib/types";

const filters = [["", "All"], ["active", "Processing"], ["ready", "Ready"], ["awaiting_source", "Needs file"], ["failed", "Failed"]] as const;

export default function ProjectsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [limit, setLimit] = useState(24);
  const query = useDeferredValue(q);
  const { data, error, mutate } = useSWR<{ total: number; items: Project[] }>(`/projects?limit=${limit}&status=${status}&q=${encodeURIComponent(query)}`, fetcher, { keepPreviousData: true, refreshInterval: (d) => (d?.items.some((p) => p.job) ? 3000 : 0) });
  return (
    <>
      <PageHeader title="Videos" action={<LinkButton href="/new" variant="primary" className="max-lg:hidden">New video</LinkButton>} />
      <div className="mb-5 flex flex-col gap-3 sm:flex-row">
        <div className="relative sm:w-72"><Search className="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint" aria-hidden /><input className="field pl-10" type="search" aria-label="Search videos" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="no-bar flex gap-1 overflow-x-auto" role="group" aria-label="Filter">{filters.map(([v, l]) => <button key={v} type="button" aria-pressed={status === v} onClick={() => setStatus(v)} className={cx("min-h-11 rounded-xl px-3.5 text-sm whitespace-nowrap", status === v ? "bg-accent-soft text-accent-ink" : "text-muted hover:text-ink")}>{l}</button>)}</div>
      </div>
      {error && !data ? <LoadError error={error} retry={() => mutate()} /> : !data ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-60" />)}</div>
        : data.items.length ? <><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{data.items.map((p) => <ProjectCard key={p.id} p={p} />)}</div>{data.total > data.items.length && <div className="mt-6 text-center"><Button onClick={() => setLimit(Math.min(100, limit + 24))} disabled={limit >= 100}>Show more</Button></div>}</>
        : q || status ? <Empty title="No videos match">Try another search or filter.</Empty> : <Empty title="No videos yet" action={<LinkButton href="/new" variant="primary">New video</LinkButton>}>Upload your first one to get clips from it.</Empty>}
    </>
  );
}
