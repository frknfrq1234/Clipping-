# ViralClip AI Studio

Turns a long video into captioned vertical clips for YouTube Shorts, Instagram Reels, Facebook Reels and TikTok. Upload a video you own, and it transcribes it, finds the strongest moments, reframes them to 9:16 around the speaker, adds word-by-word captions and exports MP4 files. You can edit everything first, then send clips to your Buffer queue.

![The clip editor](docs/images/editor.png)

## Use it now

**https://frknfrq1234.github.io/Clipping-/** runs in your browser. No account, and your videos are never uploaded. This is the browser edition; [what it can and can't do](docs/BROWSER.md).

The rest of this page is about the server edition, which adds OpenAI and Claude, Buffer posting, ChatGPT and accounts.

## What it does

- **Finds moments** with OpenAI, Claude, both, or a built-in analyser that needs no API key. Each one gets a score and the reason for it.
- **Plans new business shorts** at `/generate` with American-English narration, shot-by-shot prompts, editable captions, social copy and script/SRT exports. MP4 rendering needs a separate text-to-video provider.
- **Edits clips:** trim, caption text, five caption styles, nine fonts, colours, face-tracking or manual crop, opening title, progress bar, watermark, your own licensed music. The live preview shows the result before you export.
- **Exports** 1080×1920 MP4 with levelled sound.
- **Writes** a title, description, hashtags and a caption per platform, all editable.
- **Sends to Buffer**, by default to the end of your queue. A post counts as sent only after Buffer returns its own ID for it.
- **Works with ChatGPT and Claude** through a remote MCP server. Assistants can analyse and export, but can't publish.
- **Admin panel** for users, limits, shared keys, jobs, logs and health.

**What it doesn't do:** download from YouTube by default, because YouTube's terms don't allow it ([details](docs/YOUTUBE.md)). A score is an estimate, not a promise of views.

## Start it

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/frknfrq1234/Clipping-.git viralclip && cd viralclip
cp .env.example .env        # then fill in SECRET_KEY and POSTGRES_PASSWORD
docker compose up -d --build
```

Open http://localhost:3000 and create an account. **The first account becomes the administrator.**

**To put it online for free,** follow [docs/ORACLE.md](docs/ORACLE.md).

For other servers, Vercel, hosted databases, API keys, Buffer and ChatGPT, see **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**. The web app alone (for example on Vercel) can't process video. It needs the API and a worker running somewhere.

## Develop without Docker

You need Python 3.11 or later, Node.js 20.9 or later, and FFmpeg 5.1 or later built with libass.

```sh
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
alembic upgrade head                      # creates backend/data/viralclip.db
uvicorn app.main:app --reload             # terminal 1
python -m app.worker                      # terminal 2, with the same .venv active
```

```sh
cd frontend
npm install
npm run dev                               # terminal 3, http://localhost:3000
```

Settings go in `backend/.env`. [`.env.example`](.env.example) lists them all; none is needed for development.

## Test

```sh
cd backend && python -m pytest            # includes real FFmpeg renders, about 2 minutes
cd backend && ruff check . && ruff format --check .
cd frontend && npm run typecheck && npm run lint && npm test && npm run build
python scripts/smoke.py http://localhost:3000 video.mp4      # against a running app
```

- `TEST_DATABASE_URL=postgresql://…` runs the backend tests on PostgreSQL. Use an empty database: the tests wipe it.
- `python -m pytest -m "not media"` skips the slow renders.
- OpenAI, Claude and Buffer are replaced by stand-ins in the tests, so no keys are used.

GitHub Actions runs all of this on every push, on both databases. It also builds the containers and processes a spoken video through them from sign-up to MP4.

## How it fits together

```
browser ──> web (Next.js) ──> API (FastAPI) ──> PostgreSQL <── worker (FFmpeg, Whisper)
ChatGPT ──────^   /mcp            │                                │
                                  └──────── /data or S3 ───────────┘──> OpenAI, Claude, Buffer
```

| Folder | Contents |
|---|---|
| `frontend/` | Next.js and TypeScript interface |
| `backend/app/api/` | REST endpoints. Interactive reference at `/api/docs` |
| `backend/app/worker.py` | Runs the jobs: analyse, export, preview, send to Buffer |
| `backend/app/media/` | Reframing, captions, FFmpeg |
| `backend/app/ai/` | OpenAI and Claude clients, built-in analyser, assistant |
| `backend/app/integrations/` | Buffer and YouTube |
| `backend/app/mcp_server.py` | MCP tools and their sign-in |
| `backend/alembic/` | Database migrations |

**Security.** API keys stay on the server, encrypted, and the interface only ever sees the last few characters. Passwords are hashed with Argon2. Sessions are HttpOnly cookies, and changes are accepted only from the app's own address. Everyone sees only their own videos.

Fonts and the face detection model come with their licences in `backend/assets/`.
