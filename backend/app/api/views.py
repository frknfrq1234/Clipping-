"""Database rows to JSON."""

import hashlib
import json

from .. import service, settings_store
from ..ai.moments import estimate_count
from ..ai.providers import NAMES
from ..models import Clip, Job, MusicTrack, Project, SocialPost, User

JOB_LABELS = {"process": "Analyse video", "render": "Export clip", "preview": "Preview", "publish": "Send to Buffer"}


def iso(d):
    return d.isoformat() if d else None


def user(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "role": u.role, "ai_preference": u.ai_preference, "default_duration": u.default_duration, "created_at": iso(u.created_at)}


def job(j: Job, title: str | None = None) -> dict:
    return {
        "id": j.id, "type": j.type, "label": JOB_LABELS.get(j.type, j.type), "status": j.status, "stage": j.stage, "progress": j.progress, "attempts": j.attempts,
        "error_code": j.error_code, "error_message": j.error_message, "cancel_requested": j.cancel_requested, "project_id": j.project_id, "clip_id": j.clip_id, "title": title,
        "created_at": iso(j.created_at), "started_at": iso(j.started_at), "finished_at": iso(j.finished_at),
    }  # fmt: skip


def provider_label(value: str | None) -> str | None:
    return " + ".join(NAMES.get(v, v) for v in value.split("+")) if value else None


def project(p: Project, cfg: settings_store.ServiceSettings, clip_count: int | None = None, live: Job | None = None) -> dict:
    target = float(p.options.get("target_duration", 60))
    return {
        "id": p.id, "title": p.title, "source_type": p.source_type, "source_url": p.source_url, "author": p.author, "status": p.status, "transcript_status": p.transcript_status,
        "error_code": p.error_code, "error_message": p.error_message, "notice": p.notice, "duration": p.duration, "size_bytes": p.size_bytes, "has_source": bool(p.source_key),
        "width": p.media.get("width"), "height": p.media.get("height"), "has_audio": p.media.get("has_audio"),
        "thumbnail": f"/api/projects/{p.id}/thumbnail" if p.thumb_key else p.remote_thumbnail,
        "proxy": f"/api/projects/{p.id}/video" if p.proxy_key else None,
        "options": {k: p.options.get(k) for k in ("target_duration", "clip_count", "provider", "language", "focus", "auto_create", "import")},
        "estimated_clips": min(int(p.options.get("clip_count", 5)), estimate_count(p.duration, min(target, p.duration), cfg.max_clips_per_project)) if p.duration else None,
        "analysis_provider": provider_label(p.analysis_provider), "analysis_note": p.analysis_note, "processing_seconds": round(p.processing_seconds, 1),
        "clip_count": clip_count, "job": job(live) if live else None, "created_at": iso(p.created_at), "updated_at": iso(p.updated_at),
    }  # fmt: skip


def clip_version(c: Clip) -> str:
    return hashlib.sha256(json.dumps([c.title, c.start, c.end, c.words, c.style, c.social], sort_keys=True).encode()).hexdigest()[:16]


def clip(c: Clip, live: Job | None = None, full: bool = False) -> dict:
    v = (c.rendered_hash or "")[:10]
    out = {
        "id": c.id, "project_id": c.project_id, "title": c.title, "start": c.start, "end": c.end, "duration": round(c.end - c.start, 2), "score": c.score, "category": c.category, "reason": c.reason,
        "origin": c.origin, "status": c.status, "error_code": c.error_code, "error_message": c.error_message, "stale": service.is_stale(c), "output": c.output_meta if c.output_key else None,
        "size_bytes": c.size_bytes, "video": f"/api/clips/{c.id}/video?v={v}" if c.output_key else None, "download": f"/api/clips/{c.id}/download" if c.output_key else None,
        "thumbnail": f"/api/clips/{c.id}/thumbnail?v={v}" if c.thumb_key else None, "social": c.social, "job": job(live) if live else None, "created_at": iso(c.created_at), "updated_at": iso(c.updated_at),
    }  # fmt: skip
    if full:
        current = c.preview_key and c.preview_hash == service.spec_hash(c.start, c.end, c.words, c.style)
        out |= {"version": clip_version(c), "words": c.words, "style": c.style, "reframe": c.reframe, "preview": f"/api/clips/{c.id}/preview?v={c.preview_hash[:10]}" if current else None}
    return out


def music(m: MusicTrack) -> dict:
    return {"id": m.id, "name": m.name, "license_note": m.license_note, "duration": m.duration, "size_bytes": m.size_bytes, "url": f"/api/music/{m.id}/audio", "created_at": iso(m.created_at)}


def post(p: SocialPost, title: str | None = None, live: Job | None = None) -> dict:
    return {
        "id": p.id, "clip_id": p.clip_id, "clip_title": title, "channel_id": p.channel_id, "channel_name": p.channel_name, "service": p.service, "text": p.text, "title": p.title, "mode": p.mode,
        "scheduling_type": p.scheduling_type, "due_at": iso(p.due_at), "status": p.status, "buffer_status": p.buffer_status, "buffer_post_id": p.buffer_post_id, "error_message": p.error_message,
        "link": p.options.get("link"), "notification": p.options.get("notification"), "confirmed_at": iso(p.confirmed_at), "created_at": iso(p.created_at), "job": job(live) if live else None,
    }  # fmt: skip
