"use client";
import { use } from "react";
import { ProjectPage } from "@/components/pages/project";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ProjectPage id={use(params).id} />;
}
