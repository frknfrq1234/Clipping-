# The browser edition

`npm run build:browser` builds ViralClip as a static website. There is no server behind it: the visitor's own browser reads the video, writes the transcript, finds the moments and makes the MP4. The `Website` workflow publishes `main` to GitHub Pages.

## What it can do

| | Browser edition | Server edition |
| --- | --- | --- |
| Upload, find clips, captions, editor, 1080×1920 MP4 | Yes | Yes |
| Speech recognition | Whisper base or small, on the device | Whisper on the server, or OpenAI |
| Finding moments | Built-in analyser | Built-in, OpenAI or Claude |
| YouTube links | No, upload the file | The administrator decides |
| Posting | Share menu, or download and upload | Buffer |
| ChatGPT (MCP), accounts, admin panel | No | Yes |
| Where videos are kept | In that browser only | On the server |

OpenAI, Claude and Buffer need secret keys. A static website can't keep a secret, so those features aren't offered there.

## What a visitor needs

- A browser with WebCodecs that can encode H.264. It is tested in Chrome on Linux. Other browsers are not tested; ViralClip says so if something it needs is missing.
- The page has to stay open while it works. Closing it loses nothing: the work continues from the last saved step.
- Speed depends on the device. The first video also downloads a speech model once, 77 MB (faster) or 249 MB (more accurate).
- Clearing the site's data deletes the videos and clips.

## Building it yourself

```sh
cd frontend
npm ci
NEXT_PUBLIC_BASE_PATH=/Clipping- npm run build:browser   # the folder the site is served under; leave it out for a domain of its own
node browser/serve.mjs 4000                              # serves out/ the way GitHub Pages does
node browser/e2e.mjs http://localhost:4000/Clipping-/ browser/test/speech.mp4
```

The build downloads the speech models from Hugging Face. `node browser/prepare.mjs --no-speech` leaves them out.

## How it is made

- `lib/local/backend.ts` answers the same requests as the API, so both editions share their pages. Data is kept in IndexedDB.
- `lib/local/engine.worker.ts` decodes, follows the face, draws and encodes; `speech.worker.ts` runs Silero and Whisper.
- `analyse.ts`, `camera.ts` and `style.ts` are ports of the Python code. `backend/tests/make_parity_vectors.py` writes the answers they are tested against; run `python -m tests.make_parity_vectors` in `backend` after changing the analyser.
- `browser/sw.js` adds the headers that let WebAssembly use several cores, because GitHub Pages can't send them.
- A published GitHub Pages site can be 1 GB; this one is about 390 MB, mostly speech models.

## Posting from a phone

The site keeps the finished MP4 on the phone, so posting uses the phone itself. On the clip's **Post** tab the same
caption that is written for the platform is one tap away:

- **Share or save** opens the share menu with the video. Instagram, YouTube, Buffer and Save to Photos appear there.
  The caption is copied at the same time, because most apps drop text from a shared video.
- **Download MP4** puts the file in Downloads, which the app or Buffer can then pick.
- **Copy <platform> caption** copies the words for the tab that is open; **Title and caption** copies both.
- **Buffer** can send one video to Instagram Reels and YouTube Shorts together: create the post, attach the video,
  tick both channels, paste the caption and choose *Add to queue*. Buffer then publishes both at the times set there.
- **Open Instagram / YouTube / TikTok / Facebook** opens the app, with a line saying what that app expects.

Adding the site to the home screen (Chrome: ⋮ → *Add to Home screen*; Safari: Share → *Add to Home Screen*) gives it an
icon and opens it without the address bar. The site also asks the browser to keep its data, so clips are not cleared
when the phone is short of space.

### Export quality

Settings → **Export quality** swaps 1080 × 1920 for 720 × 1280, which is about a quarter of the pixels on a 1080p source
and takes roughly half the time on a phone. The clip's Post tab says what the MP4 actually is, size and length.

### Why a YouTube link can't be downloaded here

A web page is not allowed to read YouTube's video files: the browser's cross-origin rules and YouTube's own terms both
say no, and there is no server here to fetch the file. For a video you own, open YouTube Studio → Content → ⋮ →
Download. Anyone else's video needs the owner's permission, and YouTube's terms do not allow copying it.

Automatic posting straight to Instagram or YouTube is the same story: both require a private app key and a server to
hold it. Instagram's publishing API is not callable from a browser at all.

Buffer was checked too, because it can publish to both: its API answers a page's preflight request, but no response
carries `Access-Control-Allow-Origin`, so a browser is not allowed to read the reply. Buffer therefore works only from a
server, or by hand in its own app; the Post tab explains the hand route.
