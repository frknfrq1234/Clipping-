"use client";
import { use } from "react";
import { ClipPage } from "@/components/pages/clip";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ClipPage id={use(params).id} />;
}
