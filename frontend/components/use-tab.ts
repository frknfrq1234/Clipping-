"use client";
import { useRouter, useSearchParams } from "next/navigation";

/** Keeps the open tab in the address, so it can be linked to and survives a reload. */
export function useTab<T extends string>(all: readonly T[]): [T, (t: T) => void] {
  const router = useRouter();
  const q = useSearchParams().get("tab") as T | null;
  return [q && all.includes(q) ? q : all[0], (t) => router.replace(`?tab=${t}`, { scroll: false })];
}
