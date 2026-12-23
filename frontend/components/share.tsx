"use client";
import { Download, Share2 } from "lucide-react";
import { useState } from "react";
import { ServiceIcon, serviceName } from "@/components/bits";
import { Button, LinkButton, Notice, useFeedback } from "@/components/ui";
import { fileName } from "@/lib/edition";
import type { FullClip } from "@/lib/types";

const UPLOAD = { youtube: "https://www.youtube.com/upload", instagram: "https://www.instagram.com/", facebook: "https://www.facebook.com/reels/create", tiktok: "https://www.tiktok.com/tiktokstudio/upload" };

/** Browser edition: hands the finished MP4 to an app on this device, or to the platform's own upload page. */
export function ShareClip({ clip, onExport, caption }: { clip: FullClip; onExport: () => void; caption: string }) {
  const { fail, ok } = useFeedback();
  const [busy, setBusy] = useState(false);
  const [can] = useState(() => { try { return navigator.canShare?.({ files: [new File([""], "clip.mp4", { type: "video/mp4" })] }) ?? false; } catch { return false; } });
  const share = async () => {
    setBusy(true);
    try {
      const { clipFile } = await import("@/lib/local/service");
      const file = await clipFile(clip.id);
      navigator.clipboard?.writeText(caption).then(() => ok("Caption copied, ready to paste."), () => undefined); // most apps take the video but drop the text
      await navigator.share({ files: [file], text: caption });
    } catch (e) { if ((e as DOMException)?.name !== "AbortError") fail((e as DOMException)?.name === "NotAllowedError" ? new Error("The browser didn't open the share menu. Press Share once more.") : e); } finally { setBusy(false); }
  };
  return (
    <section>
      <h2 className="text-lg font-semibold">Post it</h2>
      {!clip.download || clip.stale ? (
        <div className="mt-3"><Notice tone="warn" title={clip.job ? "The export is still running" : clip.download ? "Export your latest changes first" : "Export this clip first"} action={!clip.job && <Button size="sm" onClick={onExport}>Export</Button>}>You need the finished MP4 to post it.</Notice></div>
      ) : (
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap gap-2">{can && <Button variant="primary" busy={busy} onClick={share}><Share2 className="size-4" aria-hidden />Share to an app</Button>}<LinkButton href={clip.download} download={fileName(clip.title, ".mp4")} variant={can ? "secondary" : "primary"}><Download className="size-4" aria-hidden />Download MP4</LinkButton></div>
          <p className="text-sm text-muted">Or download it and open the platform&apos;s upload page:</p>
          <ul className="grid gap-2 sm:grid-cols-2">{Object.entries(UPLOAD).map(([s, href]) => <li key={s}><LinkButton href={href} className="w-full"><ServiceIcon service={s} className="size-4" />{serviceName(s)}</LinkButton></li>)}</ul>
        </div>
      )}
    </section>
  );
}
