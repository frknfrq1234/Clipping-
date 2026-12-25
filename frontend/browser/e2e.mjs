// End-to-end test of the built browser edition in a real Chrome, with the real speech model:
//   node browser/e2e.mjs URL VIDEO [fast|accurate] ["words the transcript must contain"]
// Set CHROME to the browser's path if Google Chrome isn't installed the usual way.
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { chromium } from "playwright-core";

const [url, video, speech = "fast", want = ""] = process.argv.slice(2), base = url.replace(/\/*$/, "/"), minutes = Number(process.env.MINUTES ?? 20);
const t0 = Date.now(), say = (...a) => console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s`, ...a);
const ok = (yes, what) => { if (!yes) throw new Error(what); say("ok:", what); };
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args: ["--no-sandbox", ...(process.env.CHROME_ARGS ?? "").split(" ").filter(Boolean)] });
const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(e.message));
page.on("console", (m) => m.type() === "error" && problems.push(m.text().slice(0, 500)));
page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
const text = () => page.locator("#main").innerText();
const until = async (done, bad, what) => {
  for (let last = ""; ; await page.waitForTimeout(1000)) {
    const t = await text().catch(() => ""), stage = await page.locator('[role=status], [role=progressbar]').first().textContent().catch(() => "");
    if (bad.test(t)) throw new Error(`${what}: ${t.slice(0, 700)}`);
    if (done.test(t)) return say("ok:", what);
    if (stage && stage !== last) say("  ", (last = stage));
    if (Date.now() - t0 > minutes * 60000) throw new Error(`Timed out: ${what}: ${t.slice(0, 700)}`);
  }
};
let failed = null;
try {
  await page.goto(base);
  await page.waitForFunction(() => crossOriginIsolated, null, { timeout: 30000 });
  say("ok: several cores can be used");
  await page.goto(base + "new/");
  await page.setInputFiles("input[type=file]", video);
  await page.getByText("It stays on this device").waitFor({ timeout: 60000 });
  await page.getByRole("radio", { name: "15s" }).click();
  if (speech === "accurate") await page.getByRole("radio", { name: "More accurate" }).click();
  await page.locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "Create clips" }).click();
  await page.waitForURL(/projects\/view/);
  await until(/Analysed by/, /Processing stopped/, "the video was transcribed and analysed");
  await page.getByRole("tab", { name: "Transcript" }).click();
  await page.getByText(/^Language/).waitFor();
  const said = await page.getByRole("tabpanel").or(page.locator("#main ol")).last().innerText();
  say("TRANSCRIPT", (await page.getByText(/^Language/).innerText()), said.replace(/\s+/g, " "));
  for (const w of want.split(" ").filter(Boolean)) ok(said.toLowerCase().includes(w.toLowerCase()), `the transcript contains “${w}”`);
  await page.getByRole("tab", { name: /^Clips/ }).click();
  await until(/Exported/, /Export failed|No clips yet/, "a clip was exported");
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator("article a[download]").first().click()]);
  const to = process.env.OUT ?? "/tmp/clip.mp4";
  await file.saveAs(to);
  ok(/\.mp4$/.test(file.suggestedFilename()), `downloaded as ${file.suggestedFilename()}`);
  const shown = await page.evaluate(async () => { const v = document.createElement("video"); v.src = document.querySelector("article a[download]").href; await new Promise((y, n) => { v.onloadedmetadata = y; v.onerror = () => n(new Error("the MP4 doesn't play")); }); return { w: v.videoWidth, h: v.videoHeight, s: v.duration }; });
  ok(shown.w * 16 === shown.h * 9 && shown.s >= 3, `the MP4 plays: ${shown.w}×${shown.h}, ${shown.s.toFixed(1)} s`);
  // Everything is still there after a reload, and the editor opens.
  await page.reload();
  await page.getByRole("link", { name: "Edit" }).first().click();
  await page.waitForURL(/clips\/view/);
  await page.getByRole("tab", { name: "Captions" }).click();
  await page.locator("[role=tabpanel] ol li").first().waitFor();
  say("ok: the editor shows the captions");
  // The Post tab is how a phone owner gets the clip onto Instagram or YouTube: the share menu, the words, the app.
  await page.getByRole("tab", { name: "Post" }).click();
  const caption = page.getByLabel("YouTube caption");
  const words = await caption.inputValue();
  ok(words.trim().length > 20, "the Post tab has a caption to paste");
  await page.getByRole("button", { name: /^Copy YouTube caption$/ }).click();
  ok((await page.evaluate(() => navigator.clipboard.readText())) === words, "the caption is copied to the clipboard");
  ok(await page.getByRole("button", { name: /^Download MP4$/ }).count() === 1, "the MP4 can be downloaded from the Post tab");
  ok(/Add to queue/.test(await text()), "Buffer is explained on the Post tab");
  for (const app of ["Instagram", "YouTube", "TikTok", "Facebook"]) ok((await page.getByRole("link", { name: `Open ${app}` }).count()) === 1, `the ${app} app can be opened`);
  // A phone screen, where this tab matters most.
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await page.getByRole("button", { name: /^Download MP4$/ }).boundingBox();
  ok(!!box && box.height >= 44 && box.x >= 0 && box.x + box.width <= 391, "the buttons stay comfortable and on screen at 390 px");
  await page.screenshot({ path: "/tmp/e2e-phone-post.png" });
  say("ok: the phone layout of the Post tab");
  ok(!problems.length, "no errors in the browser console");
} catch (e) {
  failed = e;
  await page.screenshot({ path: "/tmp/e2e-failed.png" }).catch(() => undefined);
}
await browser.close();
if (failed) { console.log(`FAILED ${basename(video)}: ${failed.message}\n${problems.join("\n")}`); await writeFile("/tmp/e2e-failed.txt", failed.message); process.exit(1); }
say("PASSED");
