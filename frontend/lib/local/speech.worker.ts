/** Speech to text with word timestamps, on this device: Silero finds the speech, Whisper writes it down. */
import { AutoProcessor, AutoTokenizer, AutomaticSpeechRecognitionPipeline, Tensor, WhisperForConditionalGeneration, env, type PreTrainedModel, type ProgressInfo, type Processor } from "@huggingface/transformers";
import * as ort from "onnxruntime-web/webgpu";
import { mergeWords, type W } from "./analyse";
import { speechPieces } from "./dsp";
import { Problem, report, savePartial, serve, type SpeechState } from "./wire";

const RATE = 16000, FRAME = 512, CONTEXT = 64;

function setup(root: string) {
  const threads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const wasmPaths = { mjs: root + "ort/ort-wasm-simd-threaded.asyncify.mjs", wasm: root + "ort/ort-wasm-simd-threaded.asyncify.wasm" };
  Object.assign(ort.env.wasm, { wasmPaths, numThreads: threads });
  Object.assign(env.backends.onnx.wasm!, { wasmPaths, numThreads: threads });
  // Models are published with this site, so nothing about the video or its viewer goes to another company.
  env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = root + "models/";
}

/** Probability of speech for each 32 ms, as faster-whisper computes it. */
async function hear(pcm: Int16Array, root: string): Promise<Float32Array> {
  const net = await ort.InferenceSession.create(root + "models/silero_vad_v6.onnx", { executionProviders: ["wasm"] });
  const frames = Math.ceil(pcm.length / FRAME), probs = new Float32Array(frames), batch = 2000, width = FRAME + CONTEXT;
  let h = new ort.Tensor("float32", new Float32Array(128), [1, 1, 128]), c = new ort.Tensor("float32", new Float32Array(128), [1, 1, 128]);
  for (let a = 0; a < frames; a += batch) {
    const n = Math.min(batch, frames - a), x = new Float32Array(n * width);
    for (let f = 0; f < n; f++) { const from = (a + f) * FRAME - CONTEXT; for (let i = 0; i < width; i++) x[f * width + i] = (pcm[from + i] ?? 0) / 32768; }
    const r = await net.run({ input: new ort.Tensor("float32", x, [n, width]), h, c });
    probs.set(r.speech_probs.data as Float32Array, a);
    h = r.hn as typeof h; c = r.cn as typeof c;
  }
  await net.release();
  return probs;
}

async function load(model: string): Promise<AutomaticSpeechRecognitionPipeline> {
  const files = new Map<string, { loaded: number; total: number }>();
  try {
    const progress_callback = (e: ProgressInfo) => {
      if (e.status !== "progress" || !e.total) return;
      files.set(e.file, { loaded: e.loaded, total: e.total });
      const all = [...files.values()], got = all.reduce((n, f) => n + f.loaded, 0), size = all.reduce((n, f) => n + f.total, 0);
      if (size > 5e6 && got < size) report(0, `Downloading the speech model, ${Math.round(got / 1e6)} of ${Math.round(size / 1e6)} MB. Only needed once`);
    };
    // What pipeline() does, in two steps. The library only finds the small files under a path without a host. Under
    // such a path it would also request the large files once more to learn their size, so these use the full address.
    const address = env.localModelPath;
    env.localModelPath = new URL(address).pathname;
    const [tokenizer, processor] = await Promise.all([AutoTokenizer.from_pretrained(model), AutoProcessor.from_pretrained(model, {})]);
    env.localModelPath = address;
    const net = await WhisperForConditionalGeneration.from_pretrained(model, { dtype: "q8", device: "wasm", progress_callback });
    return new AutomaticSpeechRecognitionPipeline({ task: "automatic-speech-recognition", model: net, tokenizer, processor });
  } catch (e) {
    console.error(e);
    if (/memory|allocat/i.test(String(e))) throw new Problem("out_of_memory", "This device doesn't have enough free memory for speech recognition. Close other apps and try again, or choose the faster speech model in Settings.");
    throw new Problem("speech_model_unavailable", "The speech recognition model could not be downloaded. Check your connection and try again. Your progress is kept.");
  }
}

/** Whisper marks the language of a passage with its first token. */
async function detect(asr: AutomaticSpeechRecognitionPipeline, audio: Float32Array): Promise<string> {
  const { input_features } = await (asr.processor as Processor)(audio);
  const cfg = (asr.model as PreTrainedModel).generation_config as unknown as { decoder_start_token_id: number; lang_to_id: Record<string, number> };
  const { logits } = await asr.model({ input_features, decoder_input_ids: new Tensor("int64", BigInt64Array.from([BigInt(cfg.decoder_start_token_id)]), [1, 1]) });
  const p = logits.data as Float32Array;
  return Object.entries(cfg.lang_to_id).reduce((a, b) => (p[b[1]] > p[a[1]] ? b : a))[0].replace(/[<|>]/g, "");
}

/** Over music and noise Whisper can get stuck on one word. */
const unstick = (ws: W[]) => ws.filter((w, i) => i < 3 || !ws.slice(i - 3, i).every((p) => p.w.toLowerCase() === w.w.toLowerCase()));

async function transcribe({ pcm, model, language, resume }: { pcm: Int16Array<ArrayBuffer>; model: string; language: string | null; resume: SpeechState | null }, root: string): Promise<SpeechState> {
  setup(root);
  const pieces = speechPieces(await hear(pcm, root), FRAME, RATE);
  let state: SpeechState = resume?.model === model ? resume : { model, done: 0, words: [], language };
  if (!pieces.length) return state;
  const asr = await load(model);
  const cut = (p: { from: number; to: number }) => Float32Array.from(pcm.subarray(Math.round(p.from * RATE), Math.round(p.to * RATE)), (v) => v / 32768);
  report(0, "Transcribing speech");
  // The longest of the first pieces says most about the language.
  state = { ...state, language: state.language ?? (await detect(asr, cut(pieces.slice(0, 5).reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a))))) };
  const all = pieces.reduce((n, p) => n + p.to - p.from, 0);
  let heard = pieces.slice(0, state.done).reduce((n, p) => n + p.to - p.from, 0);
  for (let i = state.done; i < pieces.length; i++) {
    const p = pieces[i];
    const r = (await asr(cut(p), { language: state.language!, task: "transcribe", return_timestamps: "word" })) as { chunks?: { text: string; timestamp: [number, number | null] }[] };
    const words = (r.chunks ?? []).map((x) => ({ w: x.text, s: p.from + x.timestamp[0], e: Math.min(p.to, p.from + (x.timestamp[1] ?? x.timestamp[0] + 0.3)) }));
    state = { ...state, done: i + 1, words: [...state.words, ...unstick(mergeWords(words))] };
    heard += p.to - p.from;
    savePartial(state);
    report(heard / all);
  }
  return state;
}

serve({ transcribe });
