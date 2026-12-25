/** Video work, off the page's own thread: inspecting, reading audio, following the subject, and rendering the MP4. */
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource, Input, Mp4OutputFormat, Output, VideoSampleSink, canEncodeAudio, canEncodeVideo, type InputAudioTrack, type InputVideoTrack, type VideoSample } from "mediabunny";
import * as ort from "onnxruntime-web/webgpu";
import { trackX } from "@/lib/captions";
import { SAMPLE_FPS, camera, rolling } from "./camera";
import { fontsFor, overlay } from "./draw";
import { Resampler, energyPerSecond, mixMusic, normalize, type Stereo } from "./dsp";
import { exportWidth } from "./style";
import { Problem, report, serve, type Media, type RenderJob, type Rendered } from "./wire";

const NAMES: Record<string, string> = { hevc: "H.265 (HEVC)", avc: "H.264", av1: "AV1", vp9: "VP9", vp8: "VP8", aac: "AAC", ac3: "Dolby AC-3", eac3: "Dolby E-AC-3", mp3: "MP3", opus: "Opus" };
const nameOf = (c: string | null) => (c ? NAMES[c] ?? c.toUpperCase() : "unknown");

async function open(file: Blob) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  if (!(await input.canRead())) throw new Problem("unsupported_format", "This file can't be opened. Use an MP4, MOV, MKV or WebM video that plays on this device.");
  return input;
}
const canvas = (w: number, h: number, read = false, quality: ImageSmoothingQuality = read ? "medium" : "high") => {
  const c = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: read })!;
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = quality;
  return c;
};
const jpeg = (c: OffscreenCanvasRenderingContext2D) => c.canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });

async function probe({ file }: { file: Blob }): Promise<{ media: Media; thumbnail: Blob }> {
  using input = await open(file);
  const v = await input.getPrimaryVideoTrack();
  if (!v) throw new Problem("no_video_stream", "This file has no video track.");
  const duration = await input.computeDuration();
  if (!Number.isFinite(duration) || duration <= 0) throw new Problem("corrupt_media", "This video has no readable duration. It may be incomplete; export it again and add it once more.");
  if (duration < 5) throw new Problem("too_short", `This video is ${duration.toFixed(1)} seconds long. It needs to be at least 5 seconds.`);
  if (!(await v.canDecode())) throw new Problem("unsupported_codec", `This browser can't read ${nameOf(await v.getCodec())} video. Save the video as H.264 (on iPhone: Settings, Camera, Formats, Most Compatible), or open this page in another browser.`);
  const a = await input.getPrimaryAudioTrack();
  if (a && !(await a.canDecode())) throw new Problem("unsupported_codec", `This browser can't read this video's sound (${nameOf(await a.getCodec())}). Save the video with AAC sound, or open this page in another browser.`);
  const width = await v.getDisplayWidth(), height = await v.getDisplayHeight();
  const fps = Math.min(120, (await v.computeFrameRateMetrics()).bestGuessFrameRate || 30);
  using s = await new VideoSampleSink(v).getSample((await v.getFirstTimestamp()) + Math.min(duration * 0.1, 30));
  if (!s) throw new Problem("corrupt_media", "No picture could be read from this video. The file may be damaged.");
  const w = Math.min(960, width), c = canvas(w, Math.round((w * height) / width));
  s.draw(c, 0, 0, c.canvas.width, c.canvas.height);
  return { media: { width, height, fps, duration, has_audio: !!a, video_codec: nameOf(await v.getCodec()) }, thumbnail: await jpeg(c) };
}

async function probeMusic({ file }: { file: Blob }) {
  using input = await open(file).catch(() => { throw new Problem("unsupported_format", "This file has no readable audio. Use MP3, M4A, WAV, OGG or FLAC."); });
  const a = await input.getPrimaryAudioTrack();
  if (!a || !(await a.canDecode())) throw new Problem("unsupported_format", "This file has no readable audio. Use MP3, M4A, WAV, OGG or FLAC.");
  const duration = await a.computeDuration();
  if (duration < 1 || duration > 1200) throw new Problem("bad_duration", "Music must be between 1 second and 20 minutes long.");
  return { duration };
}

/** Decodes [start, end) at one rate, handing out blocks per channel. Gaps in the file become silence, so sound stays in sync. */
async function decode(track: InputAudioTrack, start: number, end: number, rate: number, channels: 1 | 2, sink: (blocks: Float32Array[], at: number) => void) {
  let from = 0, pos = 0, written = 0;
  let rs: Resampler[] = [];
  const write = (blocks: Float32Array[]) => { const out = blocks.map((b, i) => rs[i].push(b)); sink(out, written); written += out[0].length; };
  for await (const s of new AudioSampleSink(track).samples(start, end)) {
    using sample = s;
    if (sample.sampleRate !== from) { from = sample.sampleRate; pos = Math.round((written / rate) * from); rs = Array.from({ length: channels }, () => new Resampler(from, rate)); }
    const n = sample.numberOfFrames, want = Math.round((sample.timestamp - start) * from);
    const plane = (p: number) => { const d = new Float32Array(n); sample.copyTo(d, { planeIndex: Math.min(p, sample.numberOfChannels - 1), format: "f32-planar" }); return d; };
    let l = plane(0), r = plane(1);
    if (sample.numberOfChannels >= 6) {
      // 5.1: fold the centre (speech) and the surrounds in.
      const c = plane(2), ls = plane(4), rss = plane(5);
      l = l.map((v, i) => (v + 0.707 * c[i] + 0.707 * ls[i]) / 2.414); r = r.map((v, i) => (v + 0.707 * c[i] + 0.707 * rss[i]) / 2.414);
    }
    let blocks = channels === 2 ? [l, r] : [sample.numberOfChannels > 1 ? l.map((v, i) => (v + r[i]) / 2) : l];
    const drift = want - pos;
    if (pos === 0 ? drift > 0 : drift > from * 0.05) { for (let left = drift; left > 0; left -= from) write(blocks.map(() => new Float32Array(Math.min(left, from)))); pos += drift; }
    else if (drift < 0 && (pos === 0 || drift < -from * 0.05)) blocks = blocks.map((b) => b.subarray(Math.min(n, -drift)));
    if (blocks[0].length) { write(blocks); pos += blocks[0].length; }
  }
  if (rs.length) sink(rs.map((x) => x.flush()), written);
}

async function audio({ file, duration }: { file: Blob; duration: number }) {
  using input = await open(file);
  const track = await input.getPrimaryAudioTrack();
  const rate = 16000, pcm = new Int16Array(Math.ceil(duration * rate));
  if (track) await decode(track, 0, duration, rate, 1, ([b], at) => {
    for (let i = 0; i < b.length && at + i < pcm.length; i++) pcm[at + i] = Math.max(-32768, Math.min(32767, Math.round(b[i] * 32767)));
    report(at / pcm.length);
  });
  return { pcm, energy: energyPerSecond(pcm, rate) };
}
async function stereo(file: Blob, start: number, end: number): Promise<Stereo | null> {
  using input = await open(file);
  const track = await input.getPrimaryAudioTrack();
  if (!track) return null;
  const n = Math.round((end - start) * 48000), out: Stereo = [new Float32Array(n), new Float32Array(n)];
  await decode(track, start, end, 48000, 2, (blocks, at) => blocks.forEach((b, c) => { if (at < n) out[c].set(b.subarray(0, n - at), at); }));
  return out;
}

/** Visual change per second (0 to 1), measured on tiny greyscale frames. */
async function motion({ file, duration }: { file: Blob; duration: number }) {
  using input = await open(file);
  const v = (await input.getPrimaryVideoTrack())!;
  const c = canvas(64, 36, true), out: number[] = Array(Math.ceil(duration)).fill(0);
  let prev: Float32Array | null = null, i = 0;
  for await (const s of new VideoSampleSink(v).samplesAtTimestamps(Array.from({ length: Math.floor(duration * 2) }, (_, n) => n / 2 + 0.001))) {
    if (s) { const g = await luma(s, 64, 36, () => c); s.close(); if (prev) { const sec = i >> 1; out[sec] = Math.max(out[sec], Math.round((difference(g, prev) / 255) * 1e4) / 1e4); } prev = g; }
    report(++i / (duration * 2));
  }
  return out;
}
function grey(c: OffscreenCanvasRenderingContext2D) {
  const d = c.getImageData(0, 0, c.canvas.width, c.canvas.height).data, g = new Float32Array(d.length / 4);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return g;
}
/** The frame's brightness on a small grid. Read straight from the decoded picture, which is far quicker than drawing it. */
async function luma(s: VideoSample, w: number, h: number, small: () => OffscreenCanvasRenderingContext2D): Promise<Float32Array> {
  if (/^(I4|NV12)/.test(s.format ?? "") && !/P1[02]/.test(s.format!) && !s.rotation) {
    try {
      const data = new Uint8Array(s.allocationSize()), [{ offset, stride }] = await s.copyTo(data), g = new Float32Array(w * h);
      const cw = s.visibleRect.width / w, ch = s.visibleRect.height / h, n = 4;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let t = 0;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) t += data[offset + Math.floor((y + (j + 0.5) / n) * ch) * stride + Math.floor((x + (i + 0.5) / n) * cw)];
        g[y * w + x] = (t / (n * n) - 16) * 1.164;
      }
      return g;
    } catch (e) { console.info("Reading the frame directly failed, drawing it instead.", e); }
  }
  const c = small();
  s.draw(c, 0, 0, w, h);
  return grey(c);
}
const difference = (a: Float32Array, b: Float32Array) => { let n = 0; for (let i = 0; i < a.length; i++) n += Math.abs(a[i] - b[i]); return n / a.length; };

// --- subject tracking (backend/app/media/reframe.py) ----------------------------------------------------------

let detector: Promise<ort.InferenceSession> | null = null;
function faces(root: string) {
  ort.env.wasm.wasmPaths = { mjs: root + "ort/ort-wasm-simd-threaded.asyncify.mjs", wasm: root + "ort/ort-wasm-simd-threaded.asyncify.wasm" };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  detector ??= ort.InferenceSession.create(root + "models/yunet.onnx", { executionProviders: ["wasm"] }).catch((e) => { detector = null; console.error(e); throw new Problem("model_unavailable", "The face finder could not be downloaded. Check your connection and try again."); });
  return detector;
}
const SIDE = 640;
type Face = { x: number; w: number; h: number; score: number };
async function findFaces(net: ort.InferenceSession, c: OffscreenCanvasRenderingContext2D): Promise<Face[]> {
  const d = c.getImageData(0, 0, SIDE, SIDE).data, n = SIDE * SIDE, x = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { x[i] = d[i * 4 + 2]; x[n + i] = d[i * 4 + 1]; x[2 * n + i] = d[i * 4]; }
  const r = await net.run({ input: new ort.Tensor("float32", x, [1, 3, SIDE, SIDE]) });
  const out: Face[] = [];
  for (const s of [8, 16, 32]) {
    const [cls, obj, box] = ["cls", "obj", "bbox"].map((k) => r[`${k}_${s}`].data as Float32Array), cols = SIDE / s;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score >= 0.7) out.push({ x: ((i % cols) + box[i * 4]) * s, w: Math.exp(box[i * 4 + 2]) * s, h: Math.exp(box[i * 4 + 3]) * s, score });
    }
  }
  return out;
}

async function track(v: InputVideoTrack, media: Media, start: number, end: number, cropFrac: number, root: string): Promise<Rendered["tracking"]> {
  const net = await faces(root);
  const scale = Math.min(1, SIDE / Math.max(media.width, media.height)), dw = Math.round(media.width * scale), dh = Math.round(media.height * scale);
  const small = canvas(96, 54, true), big = canvas(SIDE, SIDE, true);
  const step = Math.max(1, Math.round(media.fps / SAMPLE_FPS));
  const times: number[] = [], found: (number | null)[] = [], moved: (number | null)[] = [], cuts: boolean[] = [];
  let prev: Float32Array | null = null, last: Float32Array | null = null, target: number | null = null, i = 0;
  for await (const s of new VideoSampleSink(v).samples(start, end)) {
    using sample = s;
    // Every frame gets a cheap cut check, so a jump lands on the exact frame of the cut.
    const g = await luma(sample, 96, 54, () => small), cut = !!prev && difference(g, prev) > 28;
    prev = g;
    if (i++ % step && !cut) continue;
    const t = Math.max(0, sample.timestamp - start);
    let mx: number | null = null;
    if (last && !cut) {
      let total = 0, weighted = 0;
      for (let p = 0; p < g.length; p++) { const d = Math.abs(g[p] - last[p]); total += d; weighted += d * ((p % 96) + 0.5); }
      if (total / g.length > 1.2) mx = weighted / total / 96;
    }
    last = g;
    sample.draw(big, 0, 0, dw, dh);
    if (cut) target = null;
    let best: number | null = null, most = 0;
    for (const f of await findFaces(net, big)) {
      const c = (f.x) / dw, stay = target !== null && Math.abs(c - target) < 0.12 ? 1.6 : 1, p = f.w * f.h * f.score * stay;
      if (p > most) { most = p; best = Math.min(1, Math.max(0, c)); }
    }
    if (best !== null) target = best;
    times.push(t); found.push(best); moved.push(mx); cuts.push(cut);
    report(0.02 + 0.18 * Math.min(1, t / (end - start)));
  }
  const coverage = times.length ? Math.round((found.filter((f) => f !== null).length / times.length) * 100) / 100 : 0;
  if (coverage >= 0.15) return { method: "face", path: camera(times, found, cuts, cropFrac), coverage };
  if (times.length && moved.filter((m) => m !== null).length / times.length >= 0.3) return { method: "motion", path: camera(times, rolling(moved, SAMPLE_FPS * 2), cuts, cropFrac), coverage };
  return { method: "center", path: [[0, 0.5]], coverage };
}

// --- rendering ---------------------------------------------------------------------------------------------------

async function loadFonts(ids: string[], root: string) {
  const set = (self as unknown as { fonts: FontFaceSet }).fonts;
  await Promise.all(ids.map(async (id) => {
    if ([...set].some((f) => f.family.replace(/["']/g, "") === `vc-${id}`)) return;
    const face = new FontFace(`vc-${id}`, `url(${root}fonts/${id}.ttf)`);
    try { set.add(await face.load()); } catch { throw new Problem("font_unavailable", "The caption font could not be downloaded. Check your connection and try again."); }
  }));
}

async function render(job: RenderJob, root: string): Promise<Rendered> {
  const { media, start, end, style } = job, dur = end - start;
  const { mode, zoom } = style.layout, fit = mode === "fit";
  const wide = media.width / media.height > 9 / 16;
  const cw = (wide ? (media.height * 9) / 16 : media.width) / zoom, ch = (wide ? media.height : (media.width * 16) / 9) / zoom;
  const detail = fit ? Math.max(ch, (media.width * 9) / 16) : ch;
  const W = job.preview ? 406 : exportWidth(detail, job.fast), H = job.preview ? 720 : Math.round((W * 16) / 9);
  const fps = Math.min(30, media.fps), bitrate = job.preview ? 1_200_000 : W === 1080 ? 6_000_000 : 3_500_000;
  if (!(await canEncodeVideo("avc", { width: W, height: H, bitrate, frameRate: fps }))) throw new Problem("no_encoder", "This browser can't create MP4 video. Open this page in Chrome, Edge or Safari on a recent device.");
  if (!(await canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }))) registerAacEncoder();
  await loadFonts(fontsFor(job.words, style), root);

  using input = await open(job.source);
  const v = await input.getPrimaryVideoTrack();
  if (!v) throw new Problem("no_video_stream", "This file has no video track.");
  const tracking = mode !== "track" ? null : cw >= media.width - 4 ? { method: "center", path: [[0, 0.5]] as [number, number][], coverage: 0 } : await track(v, media, start, end, cw / media.width, root);
  report(0.2, "Rendering video and captions");

  let sound = media.has_audio ? await stereo(job.source, start, end) : null;
  const length = Math.round(dur * 48000);
  if (job.music) {
    using m = await open(job.music);
    const music = await stereo(job.music, 0, Math.min(dur, await (await m.getPrimaryAudioTrack())!.computeDuration()));
    if (music) sound = mixMusic(sound, music, length, style.audio.music_volume, style.audio.duck);
  }
  sound ??= [new Float32Array(length), new Float32Array(length)]; // several platforms reject videos with no audio track
  if (style.audio.normalize && !job.preview) normalize(sound);
  report(0.24);

  const c = canvas(W, H, false, job.preview ? "medium" : "high"), draw = overlay(job.words, style, start, end, W, H);
  const back = canvas(27, 48), mid = canvas(108, 192);
  const path = tracking ? { ...tracking, start, end, zoom } : null;
  const paint = (s: VideoSample, t: number) => {
    if (fit) {
      // A soft, darker copy fills the frame. Drawn tiny and enlarged twice: a blur that works in every browser.
      s.drawWithFit(back, { fit: "cover" });
      mid.drawImage(back.canvas, 0, 0, 108, 192);
      c.drawImage(mid.canvas, 0, 0, W, H);
      c.fillStyle = "rgba(0,0,0,.25)"; c.fillRect(0, 0, W, H);
      const k = Math.min(W / media.width, H / media.height), w = media.width * k, h = media.height * k;
      s.draw(c, (W - w) / 2, (H - h) / 2, w, h);
    } else {
      const cx = mode === "manual" ? style.layout.x : path ? trackX(path, t - start) : 0.5, cy = mode === "center" ? 0.5 : style.layout.y;
      const x = Math.min(Math.max(cx * media.width - cw / 2, 0), media.width - cw), y = Math.min(Math.max(cy * media.height - ch / 2, 0), media.height - ch);
      s.draw(c, x, y, cw, ch, 0, 0, W, H);
    }
    draw(c, t);
  };

  const target = new BufferTarget();
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const pictures = new CanvasSource(c.canvas, { codec: "avc", bitrate, keyFrameInterval: 2 }), voices = new AudioSampleSource({ codec: "aac", bitrate: job.preview ? 96000 : 192000 });
  out.addVideoTrack(pictures, { frameRate: fps });
  out.addAudioTrack(voices);
  await out.start();
  const total = Math.max(1, Math.round(dur * fps)), poster = Math.min(total - 1, Math.round(Math.min(1, dur / 3) * fps));
  let thumbnail: Blob | null = null, i = 0, said = 0;
  const speak = async (until: number) => {
    for (; said < Math.min(length, until); said += 48000) {
      const n = Math.min(48000, length - said), data = new Float32Array(n * 2);
      data.set(sound[0].subarray(said, said + n)); data.set(sound[1].subarray(said, said + n), n);
      using a = new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: 48000, timestamp: said / 48000 });
      await voices.add(a);
    }
  };
  const times = Array.from({ length: total }, (_, n) => start + n / fps + 0.0005);
  for await (const s of new VideoSampleSink(v).samplesAtTimestamps(times)) {
    if (s) { paint(s, start + i / fps); s.close(); }
    await speak((i / fps + 1) * 48000);
    await pictures.add(i / fps, 1 / fps);
    if (i === poster) { const t = canvas(406, 720); t.drawImage(c.canvas, 0, 0, 406, 720); thumbnail = await jpeg(t); }
    if (++i % 5 === 0) report(0.24 + 0.74 * (i / total));
  }
  await speak(length);
  pictures.close(); voices.close();
  await out.finalize();

  const video = new Blob([target.buffer!], { type: "video/mp4" });
  using check = await open(video);
  const cv = await check.getPrimaryVideoTrack(), made = await check.computeDuration();
  if (!cv || !(await check.getPrimaryAudioTrack()) || (await cv.getDisplayWidth()) !== W || Math.abs(made - dur) > 1) throw new Problem("render_invalid", `The finished file failed a check (expected ${W}×${H} and ${dur.toFixed(1)} s, got ${made.toFixed(1)} s). Try again.`);
  return { video, thumbnail: thumbnail!, width: W, height: H, duration: Math.round(made * 100) / 100, fps, upscaled: !fit && ch < H * 0.95, tracking };
}

serve({ probe, probeMusic, audio, motion, render });
