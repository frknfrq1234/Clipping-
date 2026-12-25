const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"]);

/** Extract one video ID without fetching or downloading anything from YouTube. */
export function parseYouTubeId(value: string): string {
  let input = value.trim();
  if (!input.includes("://")) input = `https://${input}`;
  let url: URL;
  try { url = new URL(input); } catch { throw invalid(); }
  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host)) throw invalid("That isn't a YouTube video link. Paste a link such as https://www.youtube.com/watch?v=…, or upload the file.");
  const parts = url.pathname.split("/").filter(Boolean);
  let id = "";
  if (host.endsWith("youtu.be")) id = parts[0] ?? "";
  else if (parts[0] === "watch") id = url.searchParams.get("v") ?? "";
  else if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) id = parts[1];
  if (!VIDEO_ID.test(id)) {
    if (url.searchParams.has("list") || ["playlist", "channel", "c", "user"].includes(parts[0]) || parts[0]?.startsWith("@")) {
      throw new Error("This link points to a channel or playlist. Open one video and copy its link.");
    }
    throw invalid("This YouTube link has no valid video ID. Copy the link again from the video page.");
  }
  return id;
}

function invalid(message = "That isn't a YouTube video link. Paste a link such as https://www.youtube.com/watch?v=…, or upload the file.") {
  return new Error(message);
}

export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
