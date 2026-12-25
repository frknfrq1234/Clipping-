"use client";
import Link from "next/link";
import useSWR from "swr";
import { JobRow, ProjectCard, serviceName } from "@/components/bits";
import { useMe } from "@/components/shell";
import { Badge, Empty, LinkButton, LoadError, PageHeader, ProgressBar, Skeleton } from "@/components/ui";
import { fetcher } from "@/lib/api";
import { BROWSER } from "@/lib/edition";
import { bytes, span } from "@/lib/format";
import type { Dashboard } from "@/lib/types";

export default function DashboardPage() {
  const { data: me } = useMe();
  const { data: d, error, mutate } = useSWR<Dashboard>("/dashboard", fetcher, { refreshInterval: (x) => (x?.active_jobs.length ? 2500 : 20000) });
  if (error && !d) return <LoadError error={error} retry={() => mutate()} />;
  if (!d) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-9 w-56" /><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;
  const ai = Object.entries(d.ai) as ["openai" | "anthropic", Dashboard["ai"]["openai"]][];
  const channels = d.buffer.channels.filter((c) => c.supported);
  return (
    <>
      <PageHeader title={me?.name ? `Hello, ${me.name.split(" ")[0]}` : "Dashboard"} action={<LinkButton href="/generate">AI Generator</LinkButton>} />
      <dl className="card grid grid-cols-2 divide-line max-sm:divide-y sm:grid-cols-4 sm:divide-x [&>div]:p-4 sm:[&>div]:px-5 max-sm:[&>div:nth-child(odd)]:border-r max-sm:[&>div:nth-child(2)]:border-t-0">
        {([["Videos processed", d.stats.videos_processed], ["Clips exported", d.stats.clips], ["Processing time", span(d.stats.processing_seconds)], BROWSER ? ["Storage used", bytes(d.storage.used)] : ["Posts sent to Buffer", d.stats.posts_confirmed]] as const).map(([k, v]) => <div key={k}><dt className="text-sm text-muted">{k}</dt><dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{v}</dd></div>)}
      </dl>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0 space-y-8">
          {d.active_jobs.length > 0 && <section><h2 className="font-semibold">In progress</h2><ul className="divide-y divide-line">{d.active_jobs.map((j) => <JobRow key={j.id} job={j} onChange={() => mutate()} />)}</ul></section>}
          {d.failed_jobs.length > 0 && <section><h2 className="font-semibold">Needs attention</h2><ul className="divide-y divide-line">{d.failed_jobs.map((j) => <JobRow key={j.id} job={j} canRetry onChange={() => mutate()} />)}</ul></section>}
          <section>
            <div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">Recent videos</h2>{d.projects.length > 0 && <Link href="/projects" className="text-sm text-accent-ink hover:underline">See all</Link>}</div>
            {d.projects.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{d.projects.map((p) => <ProjectCard key={p.id} p={p} />)}</div> : <Empty title="Add your first video" action={<LinkButton href="/new" variant="primary">New video</LinkButton>}>Add a talk, podcast or stream. You&apos;ll get captioned vertical clips of its strongest moments.</Empty>}
          </section>
        </div>
        <aside className="space-y-6">
          <section className="card p-4">
            <h2 className="font-semibold">Storage</h2>
            <p className="mt-1 mb-3 text-sm text-muted">{bytes(d.storage.used)} used, {bytes(d.storage.available)} available</p>
            <ProgressBar value={d.storage.quota ? d.storage.used / d.storage.quota : 1} label="Storage used" />
          </section>
          {BROWSER ? <section className="card p-4"><h2 className="font-semibold">On this device</h2><p className="mt-2 text-sm leading-relaxed text-muted">Your videos are processed in this browser and never uploaded. They are kept only here, so download the clips you want to keep.</p></section> : <>
          <section className="card p-4">
            <h2 className="font-semibold">AI providers</h2>
            <ul className="mt-2 divide-y divide-line">
              {ai.map(([k, v]) => <li key={k} className="flex min-h-11 items-center justify-between text-[15px]">{k === "openai" ? "OpenAI" : "Claude"}{v.status === "error" ? <Badge tone="bad">Error</Badge> : v.configured ? <Badge tone={v.status === "ok" ? "good" : "neutral"}>{v.status === "ok" ? "Connected" : "Not tested"}</Badge> : <Badge>Not connected</Badge>}</li>)}
            </ul>
            {!ai.some(([, v]) => v.configured) && <p className="mt-2 text-sm text-muted">Clips are chosen by the built-in analyser until you <Link href="/settings?tab=ai" className="text-accent-ink hover:underline">add a key</Link>.</p>}
          </section>
          <section className="card p-4">
            <div className="flex items-center justify-between"><h2 className="font-semibold">Social accounts</h2>{d.buffer.error && <Badge tone="bad">Error</Badge>}</div>
            {channels.length ? <ul className="mt-2 divide-y divide-line">{channels.map((c) => <li key={c.id} className="flex min-h-11 items-center justify-between gap-2 text-[15px]"><span className="truncate">{c.name}</span><Badge tone={c.disconnected || c.locked ? "bad" : "good"}>{c.disconnected ? "Reconnect" : c.locked ? "Locked" : serviceName(c.service)}</Badge></li>)}</ul> : <p className="mt-2 text-sm text-muted">{d.buffer.connected ? "Buffer is connected, but it has no YouTube, Instagram, Facebook or TikTok channel." : <><Link href="/settings?tab=buffer" className="text-accent-ink hover:underline">Connect Buffer</Link> to queue clips to YouTube, Instagram, Facebook and TikTok.</>}</p>}
            {d.buffer.error && <p className="mt-2 text-sm text-bad">{d.buffer.error}</p>}
          </section></>}
        </aside>
      </div>
    </>
  );
}
