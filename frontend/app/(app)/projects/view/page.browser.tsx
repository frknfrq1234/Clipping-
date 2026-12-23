"use client";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ProjectPage } from "@/components/pages/project";

function Open() {
  const id = useSearchParams().get("id") ?? "";
  return <ProjectPage key={id} id={id} />;
}
export default function Page() {
  return <Suspense><Open /></Suspense>;
}
