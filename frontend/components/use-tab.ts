"use client";
import { useRouter, useSearchParams } from "next/navigation";

/** Keeps the open tab in the address, so it can be linked to and survives a reload. */
export function useTab<T extends string>(all: readonly T[]): [T, (t: T) => void] {
  const router = useRouter();
  const params = useSearchParams(), q = params.get("tab") as T | null;
  return [q && all.includes(q) ? q : all[0], (t) => {
    const next = new URLSearchParams(params);
    next.set("tab", t);
    router.replace(`?${next}`, { scroll: false });
  }];
}
