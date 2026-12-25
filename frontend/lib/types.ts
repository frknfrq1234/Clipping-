export type User = { id: string; email: string; name: string; role: "user" | "admin"; ai_preference: string; default_duration: number; speech_model?: "fast" | "accurate"; created_at: string };
export type Status = { version: string; first_run: boolean; registration_enabled: boolean; email_enabled: boolean; workers_online: number; max_upload_mb: number; max_duration_minutes: number; max_clips: number; youtube_import: boolean; mcp: boolean };
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type Job = { id: string; type: "process" | "render" | "preview" | "publish"; label: string; status: JobStatus; stage: string; progress: number; attempts: number; error_code: string | null; error_message: string | null; cancel_requested: boolean; project_id: string | null; clip_id: string | null; title: string | null; created_at: string; started_at: string | null; finished_at: string | null; can_retry?: boolean; user?: string };
export type Project = {
  id: string; title: string; source_type: "upload" | "youtube"; source_url: string | null; author: string | null; status: "awaiting_source" | "queued" | "processing" | "ready" | "failed" | "cancelled";
  transcript_status: "pending" | "processing" | "ready" | "no_speech" | "skipped" | "failed"; error_code: string | null; error_message: string | null; notice: string | null; duration: number | null; size_bytes: number; has_source: boolean;
  width: number | null; height: number | null; has_audio: boolean | null; thumbnail: string | null; proxy: string | null; options: { target_duration: number | null; clip_count: number | null; provider: string | null; focus: string | null; import: boolean | null };
  estimated_clips: number | null; analysis_provider: string | null; analysis_note: string | null; processing_seconds: number; clip_count: number | null; job: Job | null; created_at: string;
};
export type Moment = { id: string; start: number; end: number; score: number; category: string; title: string; hook: string; reason: string; provider: string; used: boolean };
export type Social = { title: string; description: string; hashtags: string[]; hook: string; youtube: string; instagram: string; facebook: string; tiktok: string; source?: string };
export type Clip = {
  id: string; project_id: string; title: string; start: number; end: number; duration: number; score: number | null; category: string | null; reason: string | null; origin: string; status: "draft" | "rendering" | "ready" | "failed";
  error_code: string | null; error_message: string | null; stale: boolean; output: { width: number; height: number; duration: number; fps: number; upscaled: boolean } | null; size_bytes: number; video: string | null; download: string | null; thumbnail: string | null;
  social: Social; job: Job | null; created_at: string; project_title?: string;
};
export type Word = { w: string; s: number; e: number; k: boolean };
export type Animation = "none" | "highlight" | "pop" | "reveal";
export type Style = {
  captions: { enabled: boolean; font: string; size: number; color: string; active_color: string; keyword_color: string; outline_color: string; outline: number; uppercase: boolean; position: number; max_words: number; animation: Animation };
  hook: { enabled: boolean; text: string; seconds: number; position: number; size: number; color: string; background: string };
  layout: { mode: "track" | "center" | "manual" | "fit"; x: number; y: number; zoom: number };
  progress_bar: { enabled: boolean; color: string; position: "top" | "bottom" };
  watermark: { enabled: boolean; text: string; opacity: number; corner: "top-left" | "top-right" | "bottom-left" | "bottom-right" };
  audio: { normalize: boolean; music_id: string | null; music_volume: number; duck: boolean };
};
export type Reframe = { method: string; path: [number, number][]; coverage: number; start: number; end: number; zoom: number };
export type FullClip = Clip & {
  version: string; words: Word[]; style: Style; reframe: Reframe | null; preview: string | null; preview_job: Job | null;
  project: { id: string; title: string; duration: number; proxy: string | null; width: number; height: number; has_audio: boolean; can_render: boolean };
};
export type Font = { id: string; label: string; url: string; scale: number };
export type Music = { id: string; name: string; license_note: string; duration: number; size_bytes: number; url: string; created_at: string };
export type Provider = { name: "openai" | "anthropic"; label: string; configured: boolean; source: string | null; masked: string | null; model: string; default_model: string; models: string[]; status: string | null; last_error: string | null; last_checked_at: string | null; shared_available: boolean };
export type Channel = { id: string; name: string; service: string; type: string | null; avatar: string | null; organization_name: string | null; disconnected: boolean; locked: boolean; queue_paused: boolean; scheduling: ("automatic" | "notification")[]; supported: boolean };
export type Buffer = { connected: boolean; oauth_available: boolean; channels: Channel[]; categories: Record<string, string>; kind?: string; email?: string; masked?: string; status?: string; last_error?: string | null; last_checked_at?: string };
export type Post = { id: string; clip_id: string | null; clip_title: string | null; channel_id: string; channel_name: string; service: string; text: string; title: string; mode: string; scheduling_type: string; due_at: string | null; status: "pending" | "uploading" | "submitting" | "confirmed" | "failed" | "unknown"; buffer_status: string | null; buffer_post_id: string | null; error_message: string | null; link: string | null; notification: string | null; confirmed_at: string | null; created_at: string; job: Job | null };
export type ChatMessage = { id: string; role: "user" | "assistant"; content: string; provider?: string; clip_ideas?: { start: number; end: number; title: string; reason: string }[]; copy_edits?: { clip_id: string; clip_title: string; field: string; value: string }[]; created_at: string };
export type Dashboard = {
  stats: { videos_processed: number; projects: number; clips: number; processing_seconds: number; posts_confirmed: number }; storage: { used: number; quota: number; available: number }; projects: Project[]; active_jobs: Job[]; failed_jobs: Job[];
  ai: Record<"openai" | "anthropic", { configured: boolean; scope: string | null; status: string | null; error?: string }>; buffer: { connected: boolean; error: string | null; channels: Channel[] }; workers_online: number;
};
export type UploadState = { id: string; filename: string; size: number; received: number; status: string; part_size: number };

// A business short is planned before it is rendered. Keeping the request and result shared
// lets the browser edition offer the same storyboard workflow as the server edition.
export type VideoObjective = "traffic" | "leads" | "brand" | "education";
export type VideoTone = "bold" | "friendly" | "educational";
export type VideoPlatform = "youtube" | "instagram" | "tiktok" | "facebook";
export type VideoPlanRequest = {
  topic: string;
  audience: string;
  objective: VideoObjective;
  duration: 30 | 45 | 60;
  tone: VideoTone;
  voice: "female" | "male";
  platform: VideoPlatform;
  notes: string;
  provider?: "auto" | "openai" | "anthropic" | "both" | "builtin";
};
export type VideoScene = {
  start: number;
  end: number;
  title: string;
  visual_prompt: string;
  narration: string;
  caption: string;
  transition: string;
};
export type VideoPlan = {
  title: string;
  hook: string;
  duration: number;
  scenes: VideoScene[];
  description: string;
  hashtags: string[];
  cta: string;
  language: "en-US";
  voice: "female" | "male";
  source: string;
  source_label: string;
  model?: string | null;
  note: string | null;
  script: string;
};
