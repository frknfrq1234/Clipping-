// The home-screen icon and web app manifest for the published site. Drawn here so no binary files are kept in the
// repository: the icon is a purple square with a play mark, the same in every size.
import { deflateSync } from "node:zlib";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** RGBA pixels to PNG bytes. */
function png(size, rgba) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4);
  head[8] = 8; head[9] = 6; head[10] = 0; head[11] = 0; head[12] = 0;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // no filter
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const TOP = [0x8b, 0x5c, 0xf6], BOTTOM = [0x4c, 0x1d, 0x95];
/**
 * @param {number} size   pixels per side
 * @param {boolean} round false leaves the purple square full bleed, for the maskable icon Android crops itself
 * @param {number} glyph  the play mark as a share of the side
 */
function draw(size, round, glyph) {
  const S = 3, N = size * S, acc = new Float64Array(size * size * 4);
  const inset = round ? 0.055 * N : 0, radius = 0.235 * N, half = N / 2;
  const g = (glyph * N) / 2, cx = N / 2, cy = N / 2; // triangle points right, centred on its own middle
  const tri = [[cx - g * 0.62, cy - g], [cx - g * 0.62, cy + g], [cx + g * 0.95, cy]];
  const side = (px, py, [ax, ay], [bx, by]) => (px - bx) * (ay - by) - (ax - bx) * (py - by);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const px = x + 0.5, py = y + 0.5;
      const qx = Math.abs(px - half) - (half - inset - radius), qy = Math.abs(py - half) - (half - inset - radius);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
      const i = (Math.floor(y / S) * size + Math.floor(x / S)) * 4;
      if (d > 0) continue;
      const t = (px + py) / (2 * N); // diagonal gradient
      const bg = [0, 1, 2].map((k) => Math.round(TOP[k] + (BOTTOM[k] - TOP[k]) * t));
      const a = side(px, py, tri[0], tri[1]), b = side(px, py, tri[1], tri[2]), c = side(px, py, tri[2], tri[0]);
      const inside = (a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0);
      const px4 = inside ? [255, 255, 255] : bg;
      for (let k = 0; k < 3; k++) acc[i + k] += px4[k];
      acc[i + 3] += 255;
    }
  }
  const out = Buffer.alloc(size * size * 4), per = S * S;
  for (let i = 0; i < acc.length; i++) out[i] = Math.round(acc[i] / per);
  return png(size, out);
}

export async function writeIcons(dir, base = "") {
  const icons = [
    { file: "icon-192.png", size: 192, round: true, glyph: 0.42 },
    { file: "icon-512.png", size: 512, round: true, glyph: 0.42 },
    { file: "icon-maskable-512.png", size: 512, round: false, glyph: 0.36 },
    { file: "apple-touch-icon.png", size: 180, round: false, glyph: 0.42 },
  ];
  for (const i of icons) await writeFile(join(dir, i.file), draw(i.size, i.round, i.glyph));
  const root = base.replace(/\/+$/, "");
  const manifest = {
    name: "ViralClip AI Studio",
    short_name: "ViralClip",
    description: "Turn long videos into captioned vertical clips, on your own device.",
    start_url: `${root}/`,
    scope: `${root}/`,
    display: "standalone",
    orientation: "any",
    background_color: "#0b0a0e",
    theme_color: "#0b0a0e",
    icons: [
      { src: `${root}/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${root}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `${root}/icon-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  await writeFile(join(dir, "manifest.webmanifest"), JSON.stringify(manifest, null, 2) + "\n");
}
