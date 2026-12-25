/** Messages between the page and its workers. */
import type { Reframe, Style, Word } from "@/lib/types";
import type { W } from "./analyse";

export type Media = { width: number; height: number; fps: number; duration: number; has_audio: boolean; video_codec: string };
export type RenderJob = { source: Blob; media: Media; start: number; end: number; words: Word[]; style: Style; music: Blob | null; preview: boolean; fast: boolean };
export type Rendered = { video: Blob; thumbnail: Blob; width: number; height: number; duration: number; fps: number; upscaled: boolean; tracking: Pick<Reframe, "method" | "path" | "coverage"> | null };
export type SpeechState = { model: string; done: number; words: W[]; language: string | null };

export type Ops = {
  probe: { in: { file: Blob }; out: { media: Media; thumbnail: Blob } };
  probeMusic: { in: { file: Blob }; out: { duration: number } };
  audio: { in: { file: Blob; duration: number }; out: { pcm: Int16Array<ArrayBuffer>; energy: number[] } };
  motion: { in: { file: Blob; duration: number }; out: number[] };
  render: { in: RenderJob; out: Rendered };
  transcribe: { in: { pcm: Int16Array<ArrayBuffer>; model: string; language: string | null; resume: SpeechState | null }; out: SpeechState };
};
export type Op = keyof Ops;
export type Request = { [K in Op]: { op: K; root: string } & Ops[K]["in"] }[Op];
export type Reply = { type: "progress"; value: number; stage?: string } | { type: "partial"; state: SpeechState } | { type: "done"; result: unknown } | { type: "error"; code: string; message: string };

/** A problem with a message meant for the user. */
export class Problem extends Error {
  constructor(public code: string, message: string) { super(message); }
}
type Handlers = { [K in Op]?: (input: Ops[K]["in"], root: string) => Promise<Ops[K]["out"]> };
const post = (r: Reply, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: Reply, t: Transferable[]): void }).postMessage(r, transfer);
export const report = (value: number, stage?: string) => post({ type: "progress", value, stage });
export const savePartial = (state: SpeechState) => post({ type: "partial", state });

export function serve(handlers: Handlers) {
  self.addEventListener("message", async (e: MessageEvent<Request>) => {
    if (!e.data?.op) return;
    try {
      const run = handlers[e.data.op] as unknown as (i: Request, root: string) => Promise<unknown>;
      const result = await run(e.data, e.data.root);
      const pcm = (result as { pcm?: Int16Array<ArrayBuffer> } | null)?.pcm;
      post({ type: "done", result }, pcm ? [pcm.buffer] : []);
    } catch (x) {
      if (x instanceof Problem) return post({ type: "error", code: x.code, message: x.message });
      console.error(x);
      const m = x instanceof Error ? x.message : String(x);
      const memory = /memory|allocation|array buffer/i.test(m);
      post({ type: "error", code: memory ? "out_of_memory" : "failed", message: memory ? "This device ran out of memory. Close other tabs and apps, or use a shorter video." : `Something went wrong while working on this video (${m.slice(0, 160)}).` });
    }
  });
}
