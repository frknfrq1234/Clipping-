"use client";
import { saveText } from "@/lib/api";
import { BROWSER, fileName } from "@/lib/edition";
import { Button, LinkButton, useFeedback } from "./ui";

/** Downloads subtitles: the server sends a file, the browser edition makes one. */
export function SrtLink({ path, title }: { path: string; title: string }) {
  const { fail } = useFeedback();
  return BROWSER ? <Button size="sm" onClick={() => saveText(path, fileName(title, ".srt")).catch(fail)}>Download SRT</Button> : <LinkButton size="sm" href={"/api" + path} download>Download SRT</LinkButton>;
}
