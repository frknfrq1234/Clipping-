"""The processing worker. Run with: python -m app.worker"""

import logging
import os
import platform
import shutil
import signal
import socket
import tempfile
import threading
import time
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, func, select, update

from . import __version__, queue, service, settings_store
from .ai import moments as ai_moments
from .ai import providers
from .config import get_settings
from .db import SessionLocal, session_scope, utcnow
from .errors import AppError
from .events import configure_logging, log_event
from .integrations import buffer as buf
from .integrations import youtube
from .media import ingest
from .media.ffmpeg import Cancelled, ffmpeg_version
from .media.render import RenderSpec, render, spec_hash
from .media.style import ClipStyle
from .models import AuthSession, Clip, EventLog, Job, Moment, MusicTrack, OAuthClient, OAuthGrant, OAuthState, Project, SocialPost, Transcript, Upload, UsageEvent, User, WorkerNode
from .speech import transcribe as stt
from .storage import get_storage, require_disk

log = logging.getLogger("viralclip.worker")


class Ctx:
    """What a running job needs: throttled progress reporting and a cancel flag."""

    def __init__(self, job: Job, worker_id: str):
        self.job_id, self.worker_id, self.cancel = job.id, worker_id, threading.Event()
        self._last = 0.0
        self._lock = threading.Lock()

    def report(self, progress: float, stage: str | None = None, force: bool = False) -> None:
        now = time.monotonic()
        with self._lock:
            if not force and stage is None and now - self._last < 1.0:
                return
            self._last = now
        vals = {"progress": round(min(1.0, max(0.0, progress)), 4)}
        if stage:
            vals["stage"] = stage
        with session_scope() as db:
            db.execute(update(Job).where(Job.id == self.job_id, Job.locked_by == self.worker_id, Job.cancel_requested.is_(False)).values(**vals))

    def span(self, lo: float, hi: float):
        return lambda p: self.report(lo + (hi - lo) * p)

    def check(self) -> None:
        if self.cancel.is_set():
            raise Cancelled


# --- process: source video -> transcript -> moments -> clips -----------------------------------------------


def process_project(job: Job, ctx: Ctx, work: Path) -> None:
    store = get_storage()
    t0 = time.monotonic()
    pid = job.project_id
    try:
        with session_scope() as db:
            p = db.get(Project, pid)
            p.status = "processing"
            cfg = settings_store.load(db, fresh=True)
            user = db.get(User, p.user_id)

        def done(step: str, **values) -> None:
            with session_scope() as db:
                row = db.get(Project, pid)
                for k, v in values.items():
                    setattr(row, k, v)
                if step not in row.steps_done:
                    row.steps_done = [*row.steps_done, step]
            for k, v in values.items():
                setattr(p, k, v)
            p.steps_done = [*p.steps_done, step]

        def todo(step: str) -> bool:
            ctx.check()
            return step not in p.steps_done

        # 1. Fetch (only for administrator-enabled YouTube imports)
        if not p.source_key:
            if not (p.source_type == "youtube" and cfg.youtube_import_enabled and youtube.importer_available()):
                raise AppError("awaiting_source", f"This server doesn't import videos from YouTube links. {youtube.UPLOAD_HINT}", 409)
            ctx.report(0.01, "Importing from YouTube")
            with session_scope() as db:
                left = service.storage_summary(db, user)["available"]
            f = youtube.download(p.youtube_id, work, max_minutes=cfg.max_duration_minutes, max_bytes=min(left, cfg.max_upload_mb * 1024 * 1024), progress=ctx.span(0.01, 0.08), cancel=ctx.cancel)
            key = f"projects/{pid}/source{f.suffix.lower()}"
            size = store.put_file(f, key)
            done("fetch", source_key=key, size_bytes=size)

        with store.local(p.source_key) as src:
            # 2. Inspect
            if todo("probe"):
                ctx.report(0.08, "Checking the video")
                info = ingest.validate_video(src, cfg.max_duration_minutes)
                require_disk(int(info["duration"] * 200_000))
                done("probe", media=info, duration=info["duration"])
            if todo("thumbnail"):
                ingest.make_thumbnail(src, work / "thumb.jpg", p.media)
                store.put_file(work / "thumb.jpg", f"projects/{pid}/thumb.jpg", "image/jpeg")
                done("thumbnail", thumb_key=f"projects/{pid}/thumb.jpg")
            # 3. Preview copy
            if todo("proxy"):
                ctx.report(0.1, "Preparing an editing copy")
                ingest.make_proxy(src, work / "proxy.mp4", p.media, ctx.span(0.1, 0.25), ctx.cancel)
                size = store.put_file(work / "proxy.mp4", f"projects/{pid}/proxy.mp4", "video/mp4")
                done("proxy", proxy_key=f"projects/{pid}/proxy.mp4", size_bytes=p.size_bytes + size)
            # 4. Audio
            if p.media["has_audio"] and todo("audio"):
                ctx.report(0.25, "Extracting audio")
                ingest.extract_audio(src, work / "audio.wav", p.media, ctx.span(0.25, 0.28), ctx.cancel)
                store.put_file(work / "audio.wav", f"projects/{pid}/audio.wav", "audio/wav")
                done("audio", audio_key=f"projects/{pid}/audio.wav")
        if todo("signals"):
            ctx.report(0.28, "Measuring loudness and movement")
            with store.local(p.proxy_key) as proxy:
                motion = ingest.motion_energy(proxy, p.duration, ctx.cancel)
            audio: list[float] = []
            if p.audio_key:
                with store.local(p.audio_key) as wav:
                    audio = ingest.audio_energy(wav)
            done("signals", signals={"audio": audio, "motion": motion})

        # 5. Transcript
        if todo("transcribe"):
            transcribe_project(p, ctx, cfg, user, done)
        # 6. Moments and clips
        if todo("analyse"):
            ctx.report(0.8, "Finding the strongest moments")
            analyse_project(p, ctx, cfg)
            done("analyse")

        ctx.report(1.0, "Done", force=True)
        with session_scope() as db:
            row = db.get(Project, pid)
            row.status, row.error_code, row.error_message = "ready", None, None
    finally:
        with session_scope() as db:
            secs = time.monotonic() - t0
            if row := db.get(Project, pid):
                row.processing_seconds += secs
                db.add(UsageEvent(user_id=row.user_id, kind="process", seconds=secs))


def transcribe_project(p: Project, ctx: Ctx, cfg, user: User, done) -> None:
    if p.options.get("skip_transcript"):
        return done("transcribe", transcript_status="skipped")
    if not p.audio_key:
        return done("transcribe", transcript_status="no_speech", notice="This video has no audio track, so there are no captions. Clips are chosen from movement.")
    ctx.report(0.3, "Transcribing speech")
    with session_scope() as db:
        db.get(Project, p.id).transcript_status = "processing"
        tr = db.get(Transcript, p.id)
        resume = tr.partial if tr else None
        key = ""
        if cfg.transcription_engine == "openai":
            pr = providers.resolve(db, user, "openai")
            key = pr.key if pr else ""

    def save(state: dict) -> None:
        with session_scope() as db:
            tr = db.get(Transcript, p.id) or Transcript(project_id=p.id, words=[], segments=[])
            tr.partial = state
            db.add(tr)

    t0 = time.monotonic()
    try:
        with get_storage().local(p.audio_key) as wav:
            res = stt.transcribe(wav, p.signals["audio"], p.duration, engine=cfg.transcription_engine, model=cfg.whisper_model, language=p.options.get("language"), api_key=key, resume=resume, on_chunk=save, progress=ctx.span(0.3, 0.8), cancel=ctx.cancel)
    except BaseException as e:
        with session_scope() as db:
            db.get(Project, p.id).transcript_status = "pending" if isinstance(e, Cancelled) else "failed"
        raise
    with session_scope() as db:
        tr = db.get(Transcript, p.id) or Transcript(project_id=p.id)
        tr.language, tr.engine, tr.words, tr.segments, tr.partial = res["language"], res["engine"], res["words"], stt.to_segments(res["words"]), None
        db.add(tr)
        db.add(UsageEvent(user_id=p.user_id, kind="transcribe", provider=res["engine"], seconds=time.monotonic() - t0))
    if res["words"]:
        done("transcribe", transcript_status="ready", notice=None)
    else:
        done("transcribe", transcript_status="no_speech", notice="No speech was found in this video, so there are no captions. Clips are chosen from loudness and movement.")


def analyse_project(p: Project, ctx: Ctx, cfg) -> None:
    opts = p.options
    target, want = float(opts.get("target_duration", 60)), int(opts.get("clip_count", 5))
    with session_scope() as db:
        user = db.get(User, p.user_id)
        tr = db.get(Transcript, p.id)
        segments, words = (tr.segments, tr.words) if tr else ([], [])
        chosen, choose_note = [], None
        try:
            chosen = providers.choose(db, user, opts.get("provider"))
        except AppError as e:
            choose_note = f"{e.message} The built-in analyser was used instead."
    want = min(want, cfg.max_clips_per_project)
    try:
        found, label, note = ai_moments.detect(chosen, segments, words, p.signals or {}, p.duration, target=min(target, p.duration), want=want, focus=opts.get("focus", ""), progress=ctx.span(0.8, 0.97))
    finally:
        with session_scope() as db:
            for pr in chosen:
                providers.record_usage(db, p.user_id, pr)
    ctx.check()
    with session_scope() as db:
        row = db.get(Project, p.id)
        db.execute(delete(Moment).where(Moment.project_id == p.id))
        rows = [Moment(project_id=p.id, start=m["start"], end=m["end"], score=m["score"], category=m["category"], title=m["title"][:200], hook=m["hook"][:200], reason=m["reason"], provider=m["provider"]) for m in found]
        db.add_all(rows)
        row.analysis_provider, row.analysis_note = label, choose_note or note
        db.flush()
        ids = [m.id for m in rows]
    if not opts.get("auto_create", True):
        return
    with SessionLocal() as db:
        row = db.get(Project, p.id)
        for mid in ids:
            try:
                clip = service.create_clip(db, row, start=(m := db.get(Moment, mid)).start, end=m.end, origin="ai", moment=m)
            except AppError as e:
                if e.code != "duplicate_clip":  # re-analysis can find the same moment again
                    raise
                continue
            service.enqueue_render(db, clip)


# --- render ----------------------------------------------------------------------------------------------------


def render_clip(job: Job, ctx: Ctx, work: Path) -> None:
    preview = job.type == "preview"
    store = get_storage()
    t0 = time.monotonic()
    with session_scope() as db:
        clip = db.get(Clip, job.clip_id)
        project = clip.project
        cfg = settings_store.load(db, fresh=True)
        style = ClipStyle.model_validate(clip.style)
        music = db.get(MusicTrack, style.audio.music_id) if style.audio.music_id else None
        if style.audio.music_id and (not music or music.user_id != clip.user_id):
            raise AppError("music_missing", "The background track for this clip was deleted. Choose another one in the editor.", 409)
        digest = spec_hash(clip.start, clip.end, clip.words, clip.style)
        old_key = clip.preview_key if preview else clip.output_key
    ctx.report(0.02, "Tracking the subject" if style.layout.mode == "track" else "Rendering")
    require_disk(200 * 1024 * 1024)
    out = work / "out.mp4"
    with store.local(project.source_key) as src, store.local(project.proxy_key) as proxy:
        # Files are placed next to each other so that S3-backed music is also on local disk.
        if music:
            with store.local(music.key) as mus:
                shutil.copyfile(mus, work / "music")
        spec = RenderSpec(source=proxy if preview else src, proxy=proxy, media={**project.media, **({"hdr": False} if preview else {})}, start=clip.start, end=clip.end, words=clip.words, style=style, music=work / "music" if music else None, preview=preview, crf=cfg.render_crf, preset=cfg.render_preset, max_fps=cfg.render_max_fps)
        if preview:
            from .media.ffmpeg import probe

            pm = probe(proxy)
            spec.media = {**spec.media, "width": pm["width"], "height": pm["height"], "rotation": 0}
        staged = False

        def prog(x: float) -> None:
            nonlocal staged
            if x >= 0.2 and not staged:
                staged = True
                ctx.report(0.2, "Rendering video and captions")
            else:
                ctx.report(x)

        meta = render(spec, out, work, prog, ctx.cancel)
        thumb = work / "thumb.jpg"
        ingest.make_thumbnail(out, thumb, {"duration": meta["duration"]}, at=min(1.0, meta["duration"] / 3))
    ctx.check()
    # A new name per render keeps browser and CDN caches honest.
    base = f"projects/{project.id}/clips/{clip.id}-{digest[:10]}{'-preview' if preview else ''}"
    size = store.put_file(out, base + ".mp4", "video/mp4")
    store.put_file(thumb, base + ".jpg", "image/jpeg")
    with session_scope() as db:
        c = db.get(Clip, clip.id)
        if c is None:  # deleted while rendering
            store.delete(base + ".mp4")
            store.delete(base + ".jpg")
            return
        tracking = meta.pop("tracking")
        if tracking:
            c.reframe = {**tracking, "start": clip.start, "end": clip.end, "zoom": style.layout.zoom}
        if preview:
            c.preview_key, c.preview_hash = base + ".mp4", digest
        else:
            c.output_key, c.output_meta, c.rendered_hash, c.size_bytes, c.thumb_key = base + ".mp4", {**meta, "rendered_at": utcnow().isoformat()}, digest, size, base + ".jpg"
            c.status, c.error_code, c.error_message = "ready", None, None
        db.add(UsageEvent(user_id=c.user_id, kind="render", seconds=time.monotonic() - t0))
    if old_key and old_key != base + ".mp4":
        store.delete(old_key)
        store.delete(old_key.removesuffix(".mp4") + ".jpg")
    ctx.report(1.0, "Done", force=True)


# --- publish to Buffer -------------------------------------------------------------------------------------------


def publish_post(job: Job, ctx: Ctx, work: Path) -> None:
    def patch(**vals):
        with session_scope() as db:
            db.execute(update(SocialPost).where(SocialPost.id == job.payload["post_id"]).values(**vals))

    with SessionLocal() as db:
        post = db.get(SocialPost, job.payload["post_id"])
        clip = db.get(Clip, post.clip_id) if post.clip_id else None
        if not clip or not clip.output_key:
            raise AppError("clip_not_rendered", "The clip hasn't been exported, so there is nothing to upload.", 409)
        api, _ = buf.for_user(db, post.user_id)
        channel = {"id": post.channel_id, "service": post.service}
        asset_id = post.buffer_asset_id if buf.asset_reusable(post.buffer_asset_id, post.asset_uploaded_at) else None
    if not asset_id:
        ctx.report(0.05, "Uploading the video to Buffer")
        patch(status="uploading")
        name = f"viralclip-{clip.id[:8]}.mp4"
        with get_storage().local(clip.output_key) as f:
            try:
                asset = api.upload(f, name, post.organization_id, ctx.span(0.05, 0.9), ctx.cancel.is_set)
            except AppError as e:
                if e.code == "cancelled":
                    raise Cancelled from e
                raise
        asset_id = asset["id"]
        patch(buffer_asset_id=asset_id, asset_uploaded_at=utcnow())
    ctx.check()
    ctx.report(0.92, "Creating the post in Buffer")
    patch(status="submitting")
    due = post.due_at.strftime("%Y-%m-%dT%H:%M:%S.000Z") if post.due_at else None
    try:
        res = api.create_post(channel=channel, text=post.text, title=post.title, asset_id=asset_id, mode=post.mode, due_at=due, scheduling_type=post.scheduling_type, options=post.options)
    except buf.AmbiguousSubmit as e:
        msg = "The connection dropped while Buffer was creating the post, so we can't tell whether it was created. Check your Buffer queue before sending again."
        patch(status="unknown", error_message=msg)
        raise AppError("buffer_unconfirmed", msg, 502) from e
    except AppError as e:  # Buffer answered, and the answer was no: safe to try again
        patch(status="failed", error_message=e.message)
        raise
    # Only now, with Buffer's own post ID in hand, is this confirmed.
    from datetime import datetime

    patch(status="confirmed", buffer_post_id=res["id"], buffer_status=res.get("status"), due_at=datetime.fromisoformat(res["dueAt"].replace("Z", "+00:00")) if res.get("dueAt") else post.due_at, confirmed_at=utcnow(), error_message=None)
    ctx.report(1.0, "Confirmed by Buffer", force=True)


HANDLERS = {"process": process_project, "render": render_clip, "preview": render_clip, "publish": publish_post}


# --- the loop -----------------------------------------------------------------------------------------------------


class Worker:
    def __init__(self, concurrency: int | None = None):
        self.id = f"{socket.gethostname()}-{os.getpid()}-{os.urandom(2).hex()}"
        self.concurrency = concurrency or get_settings().worker_concurrency
        self.stop = threading.Event()
        self.active: dict[str, Ctx] = {}
        self.lock = threading.Lock()

    def info(self) -> dict:
        ok, engine = stt.local_available()
        return {"version": __version__, "ffmpeg": ffmpeg_version(), "speech": engine if ok else None, "cpus": os.cpu_count(), "platform": platform.platform(terse=True), "youtube_import": youtube.importer_available()}

    def run(self) -> None:
        log.info("worker %s starting, concurrency %d", self.id, self.concurrency)
        with session_scope() as db:
            db.merge(WorkerNode(id=self.id, concurrency=self.concurrency, info=self.info()))
        threads = [threading.Thread(target=self._loop, name=f"slot-{i}", daemon=True) for i in range(self.concurrency)]
        for t in threads:
            t.start()
        last_upkeep = 0.0
        while not self.stop.wait(5):
            try:
                self._heartbeat()
                if time.monotonic() - last_upkeep > 3600:
                    last_upkeep = time.monotonic()
                    housekeeping()
            except Exception:
                log.exception("heartbeat failed")
        # Shutdown: hand unfinished jobs back to the queue; saved steps mean little is lost.
        with self.lock:
            for ctx in self.active.values():
                ctx.cancel.set()
        for t in threads:
            t.join(20)
        with session_scope() as db:
            db.execute(delete(WorkerNode).where(WorkerNode.id == self.id))
        log.info("worker %s stopped", self.id)

    def _heartbeat(self) -> None:
        with self.lock:
            ids = list(self.active)
        with session_scope() as db:
            now = utcnow()
            db.execute(update(WorkerNode).where(WorkerNode.id == self.id).values(last_seen_at=now, active_jobs=len(ids)))
            db.execute(delete(WorkerNode).where(WorkerNode.last_seen_at < now - timedelta(minutes=10)))
            if ids:
                db.execute(update(Job).where(Job.id.in_(ids), Job.locked_by == self.id).values(heartbeat_at=now))
                live = {j.id: j.cancel_requested for j in db.scalars(select(Job).where(Job.id.in_(ids), Job.locked_by == self.id, Job.status == "running"))}
            else:
                live = {}
        for jid in ids:
            # Cancelled by the user, or the lease was lost to another worker, or the job was deleted.
            if live.get(jid, True) and jid in self.active:
                self.active[jid].cancel.set()
        with SessionLocal() as db:
            for jid in queue.reap_stale(db):
                log_event("warning", "worker", "worker_lost", "A job was recovered after its worker stopped responding.", job_id=jid)

    def _loop(self) -> None:
        idle = 0.5
        while not self.stop.is_set():
            try:
                with SessionLocal() as db:
                    job = queue.claim(db, self.id)
            except Exception:
                log.exception("could not claim a job")
                self.stop.wait(5)
                continue
            if job is None:
                self.stop.wait(idle)
                idle = min(2.0, idle * 1.3)
                continue
            idle = 0.5
            self.execute(job)

    def execute(self, job: Job) -> None:
        ctx = Ctx(job, self.id)
        with self.lock:
            self.active[job.id] = ctx
        log.info("job %s (%s) attempt %d", job.id, job.type, job.attempts)
        t0 = time.monotonic()
        work = Path(tempfile.mkdtemp(prefix=f"{job.type}-", dir=get_settings().work_dir))
        try:
            HANDLERS[job.type](job, ctx, work)
            with SessionLocal() as db:
                queue.finish(db, job.id, self.id, status="succeeded", progress=1.0, stage="Done")
            log.info("job %s finished in %.1fs", job.id, time.monotonic() - t0)
        except Cancelled:
            self._cancelled(job)
        except Exception as e:
            if ctx.cancel.is_set():  # e.g. a file vanished because the project was deleted
                self._cancelled(job)
            else:
                self._failed(job, e)
        finally:
            with self.lock:
                self.active.pop(job.id, None)
            shutil.rmtree(work, ignore_errors=True)

    def _cancelled(self, job: Job) -> None:
        with SessionLocal() as db:
            row = db.get(Job, job.id)
            if row is None:
                return
            if self.stop.is_set() and not row.cancel_requested:
                if row.type == "publish":
                    queue.finish(db, job.id, self.id, status="failed", error_code="interrupted", error_message="The server restarted during the upload.", stage="Failed")
                    queue.mark_target_failed(db, row, "interrupted", "The server restarted during the upload. Try again.")
                    db.commit()
                else:
                    queue.finish(db, job.id, self.id, status="queued", locked_by=None, attempts=max(0, row.attempts - 1), stage="Waiting to resume", finished_at=None)
            elif queue.finish(db, job.id, self.id, status="cancelled", stage="Cancelled"):
                queue.mark_target_failed(db, row, "cancelled", "Cancelled.", cancelled=True)
                db.commit()

    def _failed(self, job: Job, e: Exception) -> None:
        if isinstance(e, AppError):
            code, msg, retry = e.code, e.message, e.retryable
        elif isinstance(e, OSError) and e.errno == 28:
            code, msg, retry = "insufficient_storage", "The server ran out of disk space.", False
        elif isinstance(e, MemoryError):
            code, msg, retry = "out_of_memory", "The server ran out of memory while processing this.", False
        else:
            code, msg, retry = "internal_error", "Something unexpected went wrong. The error was logged; try again, and contact the administrator if it repeats.", True
        log.error("job %s failed: %s %s", job.id, code, msg, exc_info=None if isinstance(e, AppError) else e)
        # The publish handler never retries by itself; see AmbiguousSubmit.
        again = retry and job.attempts < job.max_attempts and job.type in ("process", "render")
        log_event("warning" if again else "error", f"worker.{job.type}", code, msg, exc=e, user_id=job.user_id, job_id=job.id)
        with SessionLocal() as db:
            row = db.get(Job, job.id)
            if row is None:
                return
            if again:
                delay = 10 * 3 ** (job.attempts - 1)
                queue.finish(db, job.id, self.id, status="queued", locked_by=None, run_after=utcnow() + timedelta(seconds=delay), stage=f"Retrying in {delay} s: {msg}"[:120], error_code=code, error_message=msg, finished_at=None)
            elif queue.finish(db, job.id, self.id, status="failed", stage="Failed", error_code=code, error_message=msg):
                queue.mark_target_failed(db, row, code, msg)
                db.commit()


def housekeeping() -> None:
    """Hourly: drop expired rows, abandoned uploads, stray work files, and sources past retention."""
    s = get_settings()
    now = utcnow()
    with session_scope() as db:
        cfg = settings_store.load(db, fresh=True)
        db.execute(delete(AuthSession).where(AuthSession.expires_at < now))
        db.execute(delete(OAuthState).where(OAuthState.expires_at < now))
        db.execute(delete(OAuthGrant).where(OAuthGrant.expires_at < now))
        # Apps that registered for MCP access but were never approved.
        db.execute(delete(OAuthClient).where(OAuthClient.created_at < now - timedelta(days=2), OAuthClient.client_id.not_in(select(OAuthGrant.client_id))))
        db.execute(delete(EventLog).where(EventLog.created_at < now - timedelta(days=90)))
        db.execute(delete(Job).where(Job.status.in_(("succeeded", "cancelled")), Job.finished_at < now - timedelta(days=30)))
        old = db.scalars(select(Upload).where(Upload.updated_at < now - timedelta(hours=48))).all()
        for u in old:
            (s.data_dir / "uploads" / u.id).unlink(missing_ok=True)
            db.delete(u)
        if cfg.retention_days:
            store = get_storage()
            limit = now - timedelta(days=cfg.retention_days)
            for p in db.scalars(select(Project).where(Project.status == "ready", Project.source_key.is_not(None), Project.updated_at < limit)):
                for k in (p.source_key, p.audio_key):
                    store.delete(k)
                p.source_key = p.audio_key = None
                p.size_bytes = 0
                p.notice = "The original video was removed by the retention policy. Finished clips can still be downloaded."
    cutoff = time.time() - 24 * 3600
    for d in s.work_dir.iterdir():
        if d.stat().st_mtime < cutoff:
            shutil.rmtree(d, ignore_errors=True)


def refresh_posts(db, user_id: str) -> int:
    """Ask Buffer for the current state of recent posts."""
    rows = db.scalars(select(SocialPost).where(SocialPost.user_id == user_id, SocialPost.buffer_post_id.is_not(None), func.coalesce(SocialPost.buffer_status, "").not_in(("error", "removed"))).order_by(SocialPost.created_at.desc()).limit(60)).all()
    # "sent" is final, except for reminders: those are only published once the user marks them so in Buffer.
    rows = [r for r in rows if r.buffer_status != "sent" or (r.scheduling_type == "notification" and r.options.get("notification") != "markedAsPublished")][:20]
    if not rows:
        return 0
    api, _ = buf.for_user(db, user_id)
    for r in rows:
        cur = api.post(r.buffer_post_id)
        if cur is None:
            r.buffer_status, r.error_message = "removed", "This post no longer exists in Buffer."
            continue
        r.buffer_status = cur.get("status")
        r.options = {**r.options, "link": cur.get("externalLink"), "notification": cur.get("notificationStatus")}
        r.error_message = (cur.get("error") or {}).get("message") if cur.get("status") == "error" else None
    db.commit()
    return len(rows)


def main() -> None:
    configure_logging()
    w = Worker()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: w.stop.set())
    w.run()


if __name__ == "__main__":
    main()
