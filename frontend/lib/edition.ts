/**
 * One interface, two editions. The server edition talks to the ViralClip API. The browser edition is a static site
 * (GitHub Pages) where lib/local answers the same requests and does the video work on the visitor's own device.
 */
export const BROWSER = process.env.NEXT_PUBLIC_EDITION === "browser";
/** The path the site is served under, such as "/Clipping-". Empty on its own domain. */
export const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/** A static site has no pages for IDs made later, so there the ID travels in the query. */
export const projectUrl = (id: string) => (BROWSER ? `/projects/view?id=${id}` : `/projects/${id}`);
export const clipUrl = (id: string, tab?: string) => (BROWSER ? `/clips/view?id=${id}${tab ? `&tab=${tab}` : ""}` : `/clips/${id}${tab ? `?tab=${tab}` : ""}`);
/** A download name that every system accepts. */
export const fileName = (title: string, ext: string) => (title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+|\.+$/g, "").slice(0, 80) || "clip") + ext;
