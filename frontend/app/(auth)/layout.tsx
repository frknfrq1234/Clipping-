"use client";
import type { ReactNode } from "react";
import useSWR from "swr";
import { Logo } from "@/components/bits";
import { BackendMissing } from "@/components/shell";
import { Skeleton } from "@/components/ui";
import { fetcher } from "@/lib/api";
import type { Status } from "@/lib/types";

export default function AuthLayout({ children }: { children: ReactNode }) {
  const { data, error, mutate } = useSWR<Status>("/status", fetcher, { shouldRetryOnError: true });
  if (error) return <BackendMissing retry={() => mutate()} />;
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-8 flex items-center gap-2.5 text-lg font-semibold tracking-tight"><Logo className="size-9" />ViralClip AI Studio</div>
      {data ? children : <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-40" /><Skeleton className="h-11" /><Skeleton className="h-11" /></div>}
    </main>
  );
}
