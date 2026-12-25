"use client";
import { Copy, Download, ExternalLink, Share2 } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { ServiceIcon, serviceName } from "@/components/bits";
import { Button, LinkButton, Notice, useFeedback } from "@/components/ui";
import { fileName } from "@/lib/edition";
import { clock } from "@/lib/format";
import type { FullClip } from "@/lib/types";

type Service = "youtube" | "instagram" | "facebook" | "tiktok";
/** What each app expects, and where to open it. On a phone these links hand over to the app. */
const OPEN: Record<Service, { href: string; how: string }> = {
  instagram: { href: "https://www.instagram.com/", how: "Tap +, choose Reel, add the video from your gallery, then paste the caption." },
  youtube: { href: "https://www.youtube.com/upload", how: "Choose the video as a Short. It is already vertical and shorter than three minutes." },
  tiktok: { href: "https://www.tiktok.com/upload", how: "Tap +, choose Upload, add the video, then paste the caption." },
  facebook: { href: "https://www.facebook.com/reels/create", how: "Choose Reel, add the video, then paste the caption." },
};
const BUFFER = "https://publish.buffer.com/";
/** Whether this device has a share menu that takes a video file. False on the server, so the first paint is stable. */
const NOTHING_CHANGES = () => () => undefined;
const deviceCanShare = () => {
  try { return navigator.canShare?.({ files: [new File([""], "clip.mp4", { type: "video/mp4" })] }) ?? false; } catch { return false; }
};
const ORDER: Service[] = ["instagram", "youtube", "tiktok", "facebook"];

/**
 * Browser edition: the finished MP4 lives on this device, so the visitor posts it with the phone's own share menu or
 * the platform's app. Nothing is uploaded anywhere by this app.
 */
export function ShareClip({ clip, onExport, caption, platform, title }: { clip: FullClip; onExport: () => void; caption: string; platform: Service; title: string }) {
  const { fail, ok } = useFeedback();
  const [busy, setBusy] = useState(false);
  const can = useSyncExternalStore(NOTHING_CHANGES, deviceCanShare, () => false);
  const copy = async (text: string, said: string) => {
    try { await navigator.clipboard.writeText(text); ok(said); } catch { fail(new Error("This browser wouldn't copy for you. Select the caption above and copy it yourself.")); }
  };
  const share = async () => {
    setBusy(true);
    try {
      const { clipFile } = await import("@/lib/local/service");
      const file = await clipFile(clip.id);
      // Most apps drop the text from a shared video, so the words go to the clipboard as well.
      navigator.clipboard?.writeText(caption).catch(() => undefined);
      await navigator.share({ files: [file], text: caption });
    } catch (e) {
      const name = (e as DOMException)?.name;
      if (name !== "AbortError") fail(name === "NotAllowedError" ? new Error("The browser didn't open the share menu. Tap Share once more, or use Download MP4.") : e);
    } finally { setBusy(false); }
  };
  const words = [title.trim(), caption.trim()].filter(Boolean).join("\n\n");
  if (!clip.download || clip.stale) {
    return (
      <section>
        <h2 className="text-lg font-semibold">Post it</h2>
        <div className="mt-3"><Notice tone="warn" title={clip.job ? "The export is still running" : clip.download ? "Export your latest changes first" : "Export this clip first"} action={!clip.job && <Button size="sm" onClick={onExport}>Export</Button>}>You need the finished MP4 to post it.</Notice></div>
      </section>
    );
  }
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Post it</h2>
      <div className="grid gap-2 sm:flex sm:flex-wrap">
        {can && <Button variant="primary" busy={busy} onClick={share} className="min-h-12"><Share2 className="size-5" aria-hidden />Share or save</Button>}
        <LinkButton href={clip.download} download={fileName(clip.title, ".mp4")} variant={can ? "secondary" : "primary"} className="min-h-12"><Download className="size-5" aria-hidden />Download MP4</LinkButton>
        <Button onClick={() => copy(caption, "Caption copied.")} disabled={!caption.trim()} className="min-h-12"><Copy className="size-5" aria-hidden />Copy caption</Button>
      </div>
      {clip.output && <p className="text-sm text-muted">The MP4 is {clip.output.width} by {clip.output.height} pixels and {clock(clip.output.duration)} long. More speed, less size: choose 720p under Settings → Export quality.</p>}
      <p className="text-sm leading-relaxed text-muted">
        {can
          ? "Share opens your phone's menu. Pick Instagram, YouTube, Buffer or Save to Photos, and the caption is copied so you can paste it."
          : "Download the MP4, then add it in the app you post with. The caption is copied so you can paste it."}
      </p>

      <div className="space-y-2 rounded-xl border border-line p-3.5">
        <h3 className="font-medium">Words for this clip</h3>
        <p className="text-sm text-muted">This copies the caption for {serviceName(platform)}. Choose another platform in the Caption section below to copy that one instead.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => copy(caption, `${serviceName(platform)} caption copied.`)} disabled={!caption.trim()}><Copy className="size-4" aria-hidden />Copy {serviceName(platform)} caption</Button>
          <Button size="sm" variant="ghost" onClick={() => copy(words, "Title and caption copied.")} disabled={!words}><Copy className="size-4" aria-hidden />Title and caption</Button>
        </div>
      </div>

      <div className="space-y-3 rounded-xl border border-line p-3.5">
        <h3 className="font-medium">Buffer posts to both at once</h3>
        <p className="text-sm leading-relaxed text-muted">Download the MP4, open Buffer, tap Create post, add the video, tick your Instagram and YouTube channels, paste the caption and choose <span className="text-ink">Add to queue</span>. Buffer then publishes both at the times you set. A channel that isn&apos;t listed yet is connected once in Buffer under Channels.</p>
        <LinkButton href={BUFFER}><ExternalLink className="size-4" aria-hidden />Open Buffer</LinkButton>
      </div>

      <div className="space-y-2">
        <h3 className="font-medium">Or post in the app</h3>
        <ul className="grid gap-2 sm:grid-cols-2">
          {ORDER.map((s) => (
            <li key={s}>
              <LinkButton href={OPEN[s].href} className="w-full"><ServiceIcon service={s} className="size-4" />Open {serviceName(s)}</LinkButton>
              <p className="mt-1 px-1 text-sm text-muted">{OPEN[s].how}</p>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-sm text-muted">Only post videos you own or have permission to use.</p>
    </section>
  );
}
