"use client";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ClipPage } from "@/components/pages/clip";

function Open() {
  const id = useSearchParams().get("id") ?? "";
  return <ClipPage key={id} id={id} />;
}
export default function Page() {
  return <Suspense><Open /></Suspense>;
}
