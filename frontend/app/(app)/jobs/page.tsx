"use client";
import { useState } from "react";
import useSWR from "swr";
import { JobRow } from "@/components/bits";
import { Button, Empty, LoadError, PageHeader, Segmented, Skeleton } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { Job } from "@/lib/types";

export default function JobsPage() {
  const [status, setStatus] = useState<"" | "active" | "failed">("");
  const [limit, setLimit] = useState(50);
  const { data, error, mutate } = useSWR<{ total: number; items: Job[] }>(`/jobs?status=${status}&limit=${limit}`, fetcher, { keepPreviousData: true, refreshInterval: (d) => (d?.items.some((j) => j.status === "queued" || j.status === "running") ? 2000 : 15000) });
  return (
    <>
      <PageHeader title="Activity">Everything the server is working on for you, and what it finished.</PageHeader>
      <Segmented label="Filter activity" className="mb-4 max-w-sm" value={status} onChange={setStatus} options={[{ value: "", label: "All" }, { value: "active", label: "Running" }, { value: "failed", label: "Failed" }]} />
      {error && !data ? <LoadError error={error} retry={() => mutate()} /> : !data ? <Skeleton className="h-72" /> : data.items.length ? (
        <><ul className="divide-y divide-line">{data.items.map((j) => <JobRow key={j.id} job={j} canRetry={j.can_retry} onChange={() => mutate()} />)}</ul>{data.total > data.items.length && limit < 200 && <div className="mt-6 text-center"><Button onClick={() => setLimit(Math.min(200, limit + 50))}>Show more</Button></div>}</>
      ) : <Empty title={status === "failed" ? "Nothing has failed" : status === "active" ? "Nothing is running" : "No activity yet"}>{status ? undefined : "Analysis, exports and Buffer uploads show up here."}</Empty>}
    </>
  );
}
