import { describe, expect, it } from "vitest";
import { Resampler, energyPerSecond, limit, loudness, mixMusic, normalize, speechPieces, type Stereo } from "@/lib/local/dsp";

const sine = (hz: number, rate: number, seconds: number, amp = 1) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const peak = (a: Float32Array) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe("resampling", () => {
  it.each([[44100, 48000], [48000, 16000], [44100, 16000], [22050, 48000]])("%i to %i keeps the tone, its timing and its length, in uneven blocks", (from, to) => {
    const r = new Resampler(from, to), src = sine(440, from, 1);
    const parts: number[] = [];
    for (let i = 0, step = 777; i < src.length; i += step, step = (step * 7) % 2003 || 1) parts.push(...r.push(src.subarray(i, i + step)));
    parts.push(...r.flush());
    expect(Math.abs(parts.length - to)).toBeLessThan(40);
    const want = sine(440, to, 1);
    for (let i = 200; i < to - 200; i += 37) expect(parts[i]).toBeCloseTo(want[i], 2);
  });
  it("removes what the lower rate can't hold instead of folding it back", () => {
    const r = new Resampler(48000, 16000);
    expect(rms(r.push(sine(11000, 48000, 1)).subarray(100))).toBeLessThan(0.01);
  });
});

describe("loudness", () => {
  it("reads the reference tone correctly", () => {
    const t = sine(997, 48000, 5, 0.1); // -20 dBFS sine in both channels is -20 LUFS
    expect(loudness([t, t])).toBeCloseTo(-20, 0);
  });
  it("brings quiet and spiky audio to -14 LUFS without clipping", () => {
    const quiet = sine(300, 48000, 6, 0.01);
    for (let i = 0; i < quiet.length; i += 24000) for (let j = 0; j < 40; j++) quiet[i + j] = 0.2;
    const ch: Stereo = [quiet, quiet.slice()];
    normalize(ch);
    expect(Math.abs(loudness(ch) + 14)).toBeLessThan(0.6);
    expect(peak(ch[0])).toBeLessThan(0.85);
  });
  it("leaves silence alone and limits peaks", () => {
    const zero: Stereo = [new Float32Array(48000), new Float32Array(48000)];
    normalize(zero);
    expect(peak(zero[0])).toBe(0);
    const loud = sine(100, 48000, 1, 2);
    limit([loud, loud.slice()], 0.8);
    expect(peak(loud)).toBeLessThanOrEqual(0.8001);
  });
});

it("ducks music under speech and fades it out", () => {
  const music = sine(200, 48000, 1, 0.5), voice = new Float32Array(48000 * 6);
  voice.set(sine(300, 48000, 2, 0.5), 48000);
  const [l] = mixMusic([voice, voice], [music, music], voice.length, 0.4, true);
  const only = l.map((v, i) => v - voice[i]);
  const during = rms(only.subarray(72000, 140000)), before = rms(only.subarray(0, 40000));
  expect(during).toBeLessThan(before * 0.2);
  expect(rms(only.subarray(-1000))).toBeLessThan(before * 0.05);
  expect(mixMusic(null, [music, music], 48000, 0.4, true)[0].length).toBe(48000);
});

it("measures loudness each second", () => expect(energyPerSecond(Int16Array.from([...Array(100).fill(16384), ...Array(100).fill(0)]), 100)).toEqual([-6, -80]));

describe("speech pieces", () => {
  const frame = 512, rate = 16000, per = rate / frame;
  const probs = (spans: [number, number][], total: number) => Float32Array.from({ length: Math.round(total * per) }, (_, i) => (spans.some(([a, b]) => i / per >= a && i / per < b) ? 0.95 : 0.02));
  it("joins short pauses, skips long silences", () => {
    const p = speechPieces(probs([[1, 5], [6, 9], [20, 24]], 30), frame, rate);
    expect(p.map((x) => [Math.round(x.from), Math.round(x.to)])).toEqual([[1, 9], [20, 24]]);
  });
  it("cuts long speech into pieces that cover it without overlap", () => {
    const p = speechPieces(probs([[0, 100]], 100), frame, rate);
    expect(Math.max(...p.map((x) => x.to - x.from))).toBeLessThanOrEqual(28.1);
    p.slice(1).forEach((x, i) => expect(x.from).toBeCloseTo(p[i].to, 3));
    expect(p[p.length - 1].to).toBeCloseTo(100, 0);
  });
  it("finds nothing in silence", () => expect(speechPieces(probs([], 10), frame, rate)).toEqual([]));
});
