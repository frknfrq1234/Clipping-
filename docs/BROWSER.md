# The browser edition

`npm run build:browser` builds ViralClip as a static website. There is no server behind it: the visitor's own browser reads the video, writes the transcript, finds the moments and makes the MP4. The `Website` workflow publishes `main` to GitHub Pages.

## What it can do

| | Browser edition | Server edition |
| --- | --- | --- |
| Upload, find clips, captions, editor, 1080×1920 MP4 | Yes | Yes |
| Speech recognition | Whisper base or small, on the device | Whisper on the server, or OpenAI |
| Finding moments | Built-in analyser | Built-in, OpenAI or Claude |
| Business video plans and SRT exports | Built-in planner | Built-in, OpenAI or Claude |
| YouTube links | Paste a link, then attach the original file | The administrator decides |
| Posting | Share menu, or download and upload | Buffer |
| ChatGPT (MCP), accounts, admin panel | No | Yes |
| Where videos are kept | In that browser only | On the server |

For a YouTube video, paste the link and confirm that you own it or have permission to use it. The browser edition saves the link for reference, then asks you to attach the original file on the project page. It does not download videos from YouTube; if it is your upload, use **YouTube Studio → Content → ⋮ → Download** or Google Takeout first. The file is processed locally, just like an uploaded video.

OpenAI, Claude and Buffer need secret keys. A static website can't keep a secret, so those features aren't offered there. The `/generate` page uses its clearly labelled built-in business planner and downloads scripts and captions locally; it does not render an MP4 from a text prompt.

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
