/** Audio processing for the browser renderer: resampling, loudness to -14 LUFS, and music that ducks under speech. */

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Band-limited resampling of a stream, one channel. Push blocks in order, then flush. */
export class Resampler {
  private up: number;
  private down: number;
  private half: number;
  private bank: Float32Array[];
  private buf: Float32Array;
  private phase = 0; // position of the next output, in 1/up input samples after buf[half - 1]
  constructor(from: number, to: number) {
    const g = gcd(from, to);
    this.up = to / g; this.down = from / g;
    const cutoff = Math.min(1, to / from) * 0.94, zeros = 12;
    this.half = Math.ceil(zeros / cutoff);
    const taps = this.half * 2;
    this.bank = Array.from({ length: this.up }, (_, p) => {
      const h = new Float32Array(taps);
      let total = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - (this.half - 1) - p / this.up, y = x * cutoff * Math.PI;
        const window = Math.abs(x) < this.half ? 0.5 + 0.5 * Math.cos((Math.PI * x) / this.half) : 0;
        h[i] = (Math.abs(y) < 1e-9 ? 1 : Math.sin(y) / y) * window;
        total += h[i];
      }
      return h.map((v) => v / total);
    });
    this.buf = new Float32Array(this.half - 1); // silence before the start keeps the output aligned with the input
  }
  push(input: Float32Array): Float32Array {
    if (this.up === this.down) return input;
    const buf = new Float32Array(this.buf.length + input.length);
    buf.set(this.buf); buf.set(input, this.buf.length);
    const taps = this.half * 2;
    const out = new Float32Array(Math.max(0, Math.ceil(((buf.length - taps + 1) * this.up - this.phase) / this.down)));
    let pos = this.phase;
    for (let n = 0; n < out.length; n++, pos += this.down) {
      const at = Math.floor(pos / this.up), h = this.bank[pos % this.up];
      let acc = 0;
      for (let i = 0; i < taps; i++) acc += buf[at + i] * h[i];
      out[n] = acc;
    }
    const used = Math.min(buf.length, Math.floor(pos / this.up));
    this.phase = pos - used * this.up;
    this.buf = buf.slice(used);
    return out;
  }
  flush = () => (this.up === this.down ? new Float32Array(0) : this.push(new Float32Array(this.half + 1)));
}

export type Stereo = [Float32Array, Float32Array];
const db = (x: number) => 10 * Math.log10(x);

/** One EBU R128 weighting stage at 48 kHz. */
function biquad(x: Float32Array, b: number[], a: number[]): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
/** Integrated loudness in LUFS (ITU-R BS.1770) of 48 kHz stereo; -Infinity for silence. */
export function loudness(ch: Stereo): number {
  const hop = 4800;
  const k = ch.map((c) => biquad(biquad(c, [1.53512485958697, -2.69169618940638, 1.19839281085285], [-1.69065929318241, 0.73248077421585]), [1, -2, 1], [-1.99004745483398, 0.99007225036621]));
  const steps = Math.floor(ch[0].length / hop);
  const energy = Array.from({ length: steps }, (_, i) => { let e = 0; for (const c of k) for (let j = i * hop; j < (i + 1) * hop; j++) e += c[j] * c[j]; return e / hop; });
  const blocks = energy.slice(3).map((_, i) => (energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]) / 4);
  const mean = (b: number[]) => b.reduce((x, y) => x + y, 0) / b.length;
  const heard = blocks.filter((b) => -0.691 + db(b) > -70);
  if (!heard.length) return -Infinity;
  const gate = db(mean(heard)) - 10;
  return -0.691 + db(mean(heard.filter((b) => db(b) > gate)));
}

/** Holds peaks under the ceiling, turning down 5 ms ahead so nothing clicks or clips. */
export function limit(ch: Stereo, ceiling: number): void {
  const n = ch[0].length, look = 240;
  const need = new Float32Array(n);
  let any = false;
  for (let i = 0; i < n; i++) { const p = Math.max(Math.abs(ch[0][i]), Math.abs(ch[1][i])); need[i] = p > ceiling ? ceiling / p : 1; if (p > ceiling) any = true; }
  if (!any) return;
  // The smallest gain needed within the window, then an average over the same window.
  const low = new Float32Array(n), queue = new Int32Array(n);
  let head = 0, tail = 0, next = 0;
  for (let i = 0; i < n; i++) {
    for (; next < Math.min(n, i + look + 1); next++) { while (tail > head && need[queue[tail - 1]] >= need[next]) tail--; queue[tail++] = next; }
    while (queue[head] < i - look) head++;
    low[i] = need[queue[head]];
  }
  let sum = 0;
  const w = look * 2 + 1;
  for (let i = -look; i <= look; i++) sum += low[Math.min(n - 1, Math.max(0, i))];
  for (let i = 0; i < n; i++) {
    const g = Math.min(sum / w, need[i]);
    ch[0][i] *= g; ch[1][i] *= g;
    sum += low[Math.min(n - 1, i + look + 1)] - low[Math.max(0, i - look)];
  }
}

const gain = (ch: Stereo, g: number) => { for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= g; };
/** To -14 LUFS, the level social platforms play at, with peaks below -1.5 dB. */
export function normalize(ch: Stereo): void {
  for (let pass = 0; pass < 2; pass++) {
    const now = loudness(ch);
    if (now < -60) return; // silence: boosting it would only amplify hiss
    if (Math.abs(-14 - now) < 0.3 && pass) return;
    gain(ch, 10 ** (Math.min(30, -14 - now) / 20));
    limit(ch, 10 ** (-1.7 / 20));
  }
}

/** Loops the music under the clip, fades it out at the end and lowers it while someone speaks. */
export function mixMusic(voice: Stereo | null, music: Stereo, length: number, volume: number, duck: boolean, rate = 48000): Stereo {
  const out: Stereo = [new Float32Array(length), new Float32Array(length)];
  const m = music[0].length;
  const fade = Math.min(length, 1.5 * rate);
  const attack = Math.exp(-1 / (0.02 * rate)), release = Math.exp(-1 / (0.4 * rate));
  let env = 0;
  for (let i = 0; i < length; i++) {
    let g = volume * Math.min(1, (length - i) / fade);
    if (voice && duck) {
      const p = Math.max(Math.abs(voice[0][i] ?? 0), Math.abs(voice[1][i] ?? 0));
      env = p + (env - p) * (p > env ? attack : release);
      if (env > 0.03) g *= (env / 0.03) ** (1 / 8 - 1); // ratio 8 above -30 dB
    }
    for (const c of [0, 1] as const) out[c][i] = (voice?.[c][i] ?? 0) + (m ? music[c][i % m] * g : 0);
  }
  return out;
}

/** Loudness per second in dBFS, floored at -80. */
export function energyPerSecond(pcm: Int16Array, rate: number): number[] {
  const out: number[] = [];
  for (let a = 0; a < pcm.length; a += rate) {
    const b = Math.min(pcm.length, a + rate);
    let e = 0;
    for (let i = a; i < b; i++) e += (pcm[i] / 32768) ** 2;
    out.push(Math.round(Math.max(-80, 20 * Math.log10(Math.sqrt(e / (b - a)) + 1e-6)) * 10) / 10);
  }
  return out;
}

export type Speech = { from: number; to: number };
/** Speech probabilities (one per `frame` samples) to pieces of at most `max` seconds, cut where nobody is speaking. */
export function speechPieces(probs: Float32Array, frame: number, rate: number, max = 28): Speech[] {
  const sec = frame / rate, spans: Speech[] = [];
  let from = -1, quiet = 0;
  probs.forEach((p, i) => {
    if (p >= 0.5) { if (from < 0) from = i; quiet = 0; }
    else if (from >= 0 && p < 0.35 && ++quiet * sec >= 0.5) { spans.push({ from: from * sec, to: (i - quiet + 1) * sec }); from = -1; quiet = 0; }
  });
  if (from >= 0) spans.push({ from: from * sec, to: probs.length * sec });
  const pad = 0.25, total = probs.length * sec;
  const pieces: Speech[] = [];
  for (const s of spans.filter((s) => s.to - s.from >= 0.2)) {
    let a = Math.max(0, s.from - pad);
    const b = Math.min(total, s.to + pad), last = pieces[pieces.length - 1];
    if (last && b - last.from <= max && s.from - last.to < 3) { last.to = b; continue; }
    if (last) a = Math.max(a, last.to);
    while (b - a > max) {
      // Too long without a pause: cut at the quietest frame in the last third.
      const lo = Math.floor((a + max * 0.66) / sec), hi = Math.floor((a + max) / sec);
      let cut = hi;
      for (let i = lo; i < hi; i++) if (probs[i] < probs[cut]) cut = i;
      pieces.push({ from: a, to: cut * sec });
      a = cut * sec;
    }
    pieces.push({ from: a, to: b });
  }
  return pieces;
}
