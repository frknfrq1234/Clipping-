import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { captionAt, chunkWords, lineBreaks, retime, trackX, wrapText } from "@/lib/captions";
import { bytes, clock } from "@/lib/format";

const vectors = JSON.parse(readFileSync(new URL("../../backend/tests/caption_vectors.json", import.meta.url), "utf8"));

describe("captions", () => {
  it("groups words exactly like the renderer", () => {
    for (const v of vectors) expect(chunkWords(v.words as { w: string; s: number; e: number }[], v.max_words).map((c) => c.map((w) => w.w))).toEqual(v.chunks);
  });
  it("finds the spoken word and hides captions in silence", () => {
    const words = [{ w: "one", s: 1, e: 1.4, k: false }, { w: "two", s: 1.5, e: 2, k: false }];
    const c = chunkWords(words, 4);
    expect(captionAt(c, 0.5, 10)).toBeNull();
    expect(captionAt(c, 1.6, 10)?.index).toBe(1);
    expect(captionAt(c, 2.2, 10)?.index).toBe(1);
    expect(captionAt(c, 3, 10)).toBeNull();
  });
  it("jumps at cuts and glides otherwise", () => {
    const r = { method: "face", coverage: 1, start: 0, end: 9, zoom: 1, path: [[0, 0.3], [4, 0.4], [4.1, 0.8], [9, 0.8]] as [number, number][] };
    expect(trackX(r, 2)).toBeCloseTo(0.35);
    expect(trackX(r, 4.05)).toBe(0.4);
    expect(trackX(r, 4.1)).toBeCloseTo(0.8);
  });
});
describe("caption editing", () => {
  it("breaks lines exactly like the renderer", () => {
    const cases = JSON.parse(readFileSync(new URL("../../backend/tests/break_vectors.json", import.meta.url), "utf8"));
    for (const c of cases) expect([...lineBreaks(c.widths, c.space, c.limit)].sort()).toEqual(c.breaks);
  });
  it("wraps titles greedily", () => expect(wrapText("one two three four", (s) => s.length, 8)).toEqual(["one two", "three", "four"]));
  it("keeps word timing when a word is corrected, and shares it when words are added", () => {
    const old = [{ w: "their", s: 1, e: 1.5, k: false }, { w: "Money", s: 1.6, e: 2, k: true }];
    expect(retime(old, "there Money")).toEqual([{ ...old[0], w: "there" }, old[1]]);
    const r = retime(old, "all of their money");
    expect(r).toHaveLength(4);
    expect(r[0].s).toBe(1);
    expect(r[3].e).toBeCloseTo(2);
    expect(r[3].k).toBe(true);
    for (const w of r) expect(w.e).toBeGreaterThan(w.s);
    expect(retime(old, "  ")).toEqual([]);
  });
});
describe("format", () => {
  it("formats time and size", () => {
    expect(clock(75)).toBe("1:15");
    expect(clock(3661.25, true)).toBe("1:01:01.3");
    expect(clock(59.96, true)).toBe("1:00.0");
    expect(bytes(1_500_000)).toBe("1.5 MB");
  });
});
