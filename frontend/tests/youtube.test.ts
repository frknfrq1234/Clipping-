import { describe, expect, it } from "vitest";
import { parseYouTubeId, youtubeWatchUrl } from "@/lib/youtube";

describe("YouTube video links", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "dQw4w9WgXcQ"],
    ["youtu.be/dQw4w9WgXcQ?si=1", "dQw4w9WgXcQ"],
    ["https://m.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
  ])("extracts the ID from %s", (url, id) => {
    expect(parseYouTubeId(url)).toBe(id);
    expect(youtubeWatchUrl(id)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  it.each([
    "https://www.youtube.com/playlist?list=PL1",
    "https://www.youtube.com/@someone",
    "https://evil.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/short",
    "http://[bad",
    "",
  ])("rejects %s", (url) => {
    expect(() => parseYouTubeId(url)).toThrow();
  });
});
