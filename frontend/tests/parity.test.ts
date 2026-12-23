import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as A from "@/lib/local/analyse";
import { camera } from "@/lib/local/camera";
import { FONTS, defaultStyle, specHash } from "@/lib/local/style";

/** Written by backend/tests/make_parity_vectors.py from the server's own code. */
const v = JSON.parse(readFileSync(new URL("../../backend/tests/parity_vectors.json", import.meta.url), "utf8"));

describe("the browser analyser agrees with the server's", () => {
  it.each((v.talks as unknown[]).map((t, i) => ({ t, i })))("talk $i", ({ t }) => {
    const c = t as { words: A.W[]; segments: A.Segment[]; duration: number; audio: number[]; motion: number[]; target: number; want: number; moments: A.Candidate[]; marked: A.W[]; srt: string };
    expect(A.toSegments(c.words)).toEqual(c.segments);
    expect(A.markKeywords(c.words)).toEqual(c.marked);
    expect(A.toSrt(c.words, 3, 20)).toBe(c.srt);
    expect(A.detect(c.segments, c.words, c, c.duration, c.target, c.want)).toEqual(c.moments);
  });
  it("ranks silent footage by activity", () => {
    const s = v.silent;
    expect(A.detect([], [], s, s.duration, s.target, s.want)).toEqual(s.moments);
  });
  it("writes the same copy", () => { for (const c of v.copy) expect(A.writeCopy(c.text, c.title)).toEqual(c.out); });
  it("reads subtitles", () => expect(A.parseSubtitles(v.subtitles.srt, v.subtitles.duration)).toEqual(v.subtitles.words));
  it("moves the camera the same way", () => {
    for (const c of v.camera) {
      const path = camera(c.times, c.raw, c.cuts, c.crop);
      expect(path.length).toBe(c.path.length);
      path.forEach(([t, x], i) => { expect(t).toBeCloseTo(c.path[i][0], 3); expect(x).toBeCloseTo(c.path[i][1], 3); });
    }
  });
  it("has the same fonts and defaults", () => {
    expect(Object.fromEntries(FONTS.map((f) => [f.id, f.scale]))).toEqual(v.fonts);
    expect(defaultStyle()).toEqual(v.style);
  });
});

describe("spec hash", () => {
  const w = [{ w: "hi", s: 1, e: 2, k: false }, { w: "later", s: 50, e: 51, k: false }];
  it("ignores words outside the clip and notices every setting", () => {
    const st = defaultStyle(), base = specHash(0, 10, w, st);
    expect(specHash(0, 10, [w[0]], st)).toBe(base);
    expect(specHash(0, 10, w, { ...st, layout: { ...st.layout, zoom: 1.1 } })).not.toBe(base);
    expect(specHash(0, 10, [{ ...w[0], k: true }], st)).not.toBe(base);
  });
});
