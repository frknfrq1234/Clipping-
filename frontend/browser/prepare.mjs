// Collects what the browser edition serves next to its pages: fonts, WebAssembly and models. Run before building it.
//   node browser/prepare.mjs             with the speech models, from Hugging Face (about 330 MB)
//   node browser/prepare.mjs --no-speech without them
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { writeIcons } from "./icons.mjs";

const web = dirname(dirname(fileURLToPath(import.meta.url))), pub = join(web, "public"), assets = join(web, "../backend/assets");
const copy = async (from, to) => { await mkdir(dirname(join(pub, to)), { recursive: true }); await copyFile(from, join(pub, to)); };

const ort = join(web, "node_modules/onnxruntime-web/dist");
for (const f of ["mjs", "wasm"]) await copy(join(ort, `ort-wasm-simd-threaded.asyncify.${f}`), `ort/ort-wasm-simd-threaded.asyncify.${f}`);
// The font files behind each caption font, as listed in backend/app/media/style.py.
const style = await readFile(join(web, "../backend/app/media/style.py"), "utf8");
const fonts = [...style.matchAll(/^ {4}"(\w+)": \("([\w-]+\.ttf)"/gm)];
if (fonts.length < 9) throw new Error("The font list in style.py could not be read.");
for (const [, id, file] of fonts) await copy(join(assets, "fonts", file), `fonts/${id}.ttf`);
// The home-screen icon and web app manifest, drawn from code in browser/icons.mjs.
await writeIcons(pub, process.env.NEXT_PUBLIC_BASE_PATH ?? "");
await copy(join(assets, "models/face_detection_yunet_2023mar.onnx"), "models/yunet.onnx");
await copy(join(web, "browser/silero_vad_v6.onnx"), "models/silero_vad_v6.onnx");
await copy(join(web, "browser/sw.js"), "sw.js");

if (!process.argv.includes("--no-speech")) {
  const files = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json", "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"];
  for (const model of ["onnx-community/whisper-base_timestamped", "onnx-community/whisper-small_timestamped"]) for (const f of files) {
    const to = join(pub, "models", model, f);
    if (await stat(to).then((s) => s.size > 0, () => false)) continue;
    await mkdir(dirname(to), { recursive: true });
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(`https://huggingface.co/${model}/resolve/main/${f}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await pipeline(Readable.fromWeb(res.body), createWriteStream(to + ".part"));
        await rename(to + ".part", to);
        console.log(`${model}/${f}  ${((await stat(to)).size / 1e6).toFixed(1)} MB`);
        break;
      } catch (e) {
        await rm(to + ".part", { force: true });
        if (attempt === 4) throw new Error(`Could not download ${model}/${f}: ${e.message}`, { cause: e });
        await new Promise((r) => setTimeout(r, attempt * 3000));
      }
    }
  }
}
console.log("Ready in frontend/public");
