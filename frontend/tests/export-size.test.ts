import { describe, expect, it } from "vitest";
import { exportWidth } from "@/lib/local/style";

describe("export size", () => {
  it("exports a detailed vertical video at 1080 by 1920", () => expect([exportWidth(1080, false), (exportWidth(1080, false) * 16) / 9]).toEqual([1080, 1920]));
  it("halves the work when fast is chosen", () => expect(exportWidth(1080, true)).toBe(720));
  it("gives a whole number of pixels at 720p", () => expect((exportWidth(1080, true) * 16) / 9).toBe(1280));
  it("doesn't upscale a video that has less detail than 720p", () => expect(exportWidth(540, false)).toBe(720));
  it("keeps a 720p source at 720p instead of doubling the work", () => expect(exportWidth(720, false)).toBe(720));
  it("still gives a 1080p source the full size", () => expect(exportWidth(1080, false)).toBe(1080));
});
