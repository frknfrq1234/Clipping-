# Deployment

ViralClip has four parts:

| Part | What it does | Where it can run |
|---|---|---|
| **Web** (`frontend/`) | The interface. Passes `/api`, `/mcp` and sign-in requests on to the API | Anywhere that runs Node.js, including Vercel |
| **API** (`backend/`) | REST API, MCP server, uploads | A server or container with a disk |
| **Worker** (`backend/`, other command) | Transcribes, finds moments, renders video, uploads to Buffer | A server or container with a disk and real CPU |
| **PostgreSQL** | Data and the job queue | Included in Docker Compose, or any hosted PostgreSQL |

The API and worker can't run on Vercel or similar serverless hosts: video processing takes minutes, and needs FFmpeg and disk space.

**Size:** 2 CPU cores and 4 GB RAM is a workable minimum with the default `small` speech model. On a machine like that, a two-minute test video took about 65 seconds to analyse, and a 30-second clip about 19 seconds to export. More cores help directly. Allow disk for the originals: roughly 1 GB per hour of 1080p video.

## Quickest: one command on a new server

On a fresh Ubuntu or Debian server with ports 80 and 443 open:

```sh
curl -fsSL https://raw.githubusercontent.com/frknfrq1234/Clipping-/main/scripts/install.sh | sudo bash
```

It installs Docker, creates the secrets and an administrator account, starts everything, and sets up HTTPS on a free address or on your own `DOMAIN`. Run it again to update. For a free server, follow **[ORACLE.md](ORACLE.md)** step by step.

## Option A: one server with Docker

1. Install Docker, then:

   ```sh
   git clone https://github.com/frknfrq1234/Clipping-.git viralclip && cd viralclip
   cp .env.example .env
   ```
2. Edit `.env`. Fill in `SECRET_KEY` and `POSTGRES_PASSWORD` with the commands shown there.
3. For a public server, point your domain at it and set `APP_URL=https://clips.example.com` and `DOMAIN=clips.example.com`.
4. Start it:

   ```sh
   docker compose up -d --build                    # on your own computer: http://localhost:3000
   docker compose --profile https up -d --build    # on a server: HTTPS with an automatic certificate
   ```
5. **Create your account straight away. The first account becomes the administrator.** To avoid the race on a public server, set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` before the first start. You can close registration under Admin → Settings.
6. Open **Admin → Health**. Every line should be green.

The first video takes longer, because the worker downloads the speech model (about 480 MB for `small`).

**Update:** `git pull && docker compose up -d --build`. The API updates the database as it starts.

**Back up** the `db` and `data` volumes together with your `.env`. Without the same `SECRET_KEY`, stored API keys can't be read.

**Already have a reverse proxy?** Leave out the `https` profile and point it at `127.0.0.1:3000`. Allow request bodies of at least 32 MB and read timeouts of 10 minutes.

## Option B: web on Vercel, backend elsewhere

1. Run `api`, `worker` and `db` on a server (Option A without `web`) or on a container host. The API needs a public HTTPS address, such as `https://api.example.com`.
2. In Vercel, import the repository and set **Root Directory** to `frontend`.
3. Add the environment variable `BACKEND_URL=https://api.example.com`, then deploy. It is read at build time, so redeploy after changing it.
4. On the backend, set `APP_URL` to the Vercel address or your own domain. The API refuses changes sent from any other site.

Until `BACKEND_URL` is set, the site shows a setup screen instead of an app that can't work.

### Container hosts (Railway, Render, Fly.io and similar)

Build `backend/Dockerfile` with `backend` as the context.

- **API:** the image's default command. It listens on `$PORT`, or 8000. Health check: `/api/health`.
- **Worker:** command `python -m app.worker`, no public port.
- The API and worker must share files. Give both the same volume at `/data`, or set `STORAGE_BACKEND=s3` with an S3-compatible bucket. If your host can't attach one volume to two services and you don't want S3, run a single API container with `EMBEDDED_WORKER=true`.
- Both need the same `SECRET_KEY`, `DATABASE_URL` and `APP_URL`.

## Database

`DATABASE_URL` takes any PostgreSQL URL. For Supabase, use the **session pooler** connection string from Project → Connect and a project meant for this app, because the tables are created in the `public` schema. If you use Supabase's Data API in the same project, turn on row level security for these tables or stop exposing `public`: ViralClip connects directly and doesn't use the Data API.

SQLite is the default without Docker. It's fine for one machine.

```sh
cd backend
alembic upgrade head      # create or update the tables
alembic check             # confirm they match the code
```

## Connecting services

Everything here is optional. The app works without it, using its built-in analyser.

| Service | How |
|---|---|
| **OpenAI / Claude** | Shared key: Admin → Integrations, or `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`. Personal key: each user's Settings → AI. Keys are tested, encrypted, and never sent to the browser. |
| **Buffer** | Each user pastes an API key from Buffer → Settings → API. Keys made before 3 December 2026 can't upload video, so make a new one. For a "Sign in with Buffer" button, register an app with Buffer using the redirect address shown in Admin → Integrations, and enter the client ID and secret there. |
| **Email** | `SMTP_*` in `.env`. Without it, administrators can create password reset links under Admin → Users. |
| **S3 storage** | `STORAGE_BACKEND=s3` and `S3_*`. The bucket can stay private. |

## ChatGPT and other assistants (MCP)

The MCP server is part of the API, at `https://your-address/mcp`. It needs a public HTTPS address.

1. In ChatGPT, open Plugins and add a custom MCP server. What your plan allows varies; some plans only get the read-only tools.
2. Enter `https://your-address/mcp` and choose OAuth.
3. You're sent to ViralClip to sign in and approve.

Assistants that take a bearer token instead can use one from **Settings → ChatGPT & MCP**. A token can be limited to reading.

| Tool | Changes something |
|---|---|
| `list_videos` | no |
| `analyse_video` | yes: starts an analysis of a video that is already in the account |
| `find_viral_moments` | no |
| `create_clip` | yes |
| `list_generated_clips` | no |
| `get_processing_status` | no |
| `generate_social_caption` | yes: saves the text on the clip |
| `export_clip` | yes: renders, and returns a download link that expires |

There is no publishing tool. Only a signed-in person can send a clip to Buffer, from the app.

## Running workers at scale

Start more workers with `docker compose up -d --scale worker=3`, or raise `WORKER_CONCURRENCY`. Jobs are claimed in the database, so two workers never take the same one. If a worker dies, another picks up its analysis or export after about 90 seconds. Buffer uploads are never repeated automatically, because that could post twice.

Sign-in and request limits are counted in memory by each API process. Run one API process unless you add limits in front of it.

## Checking a deployment

```sh
python scripts/smoke.py https://your-address some-video.mp4
```

It signs up, uploads the video, waits for the clip, and downloads the MP4. Registration has to be open.

| Symptom | Cause |
|---|---|
| "The processing server isn't responding" | The API is down, or `BACKEND_URL` was wrong when the web app was built |
| "No processing worker is running" | Start the worker, and check that it uses the same `DATABASE_URL` |
| "This request came from another website" | `APP_URL` isn't the address in your browser |
| Signed out right after signing in | You're on plain `http://` at an address other than localhost. Use HTTPS, or set `COOKIE_SECURE=false` on a private network |
| Jobs fail with "The stored file no longer exists" | The API and worker don't share `/data` or a bucket |
