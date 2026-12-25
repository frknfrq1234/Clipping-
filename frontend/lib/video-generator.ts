import type { VideoPlan, VideoPlanRequest, VideoScene } from "./types";

export const DEFAULT_VIDEO_REQUEST: VideoPlanRequest = {
  topic: "Helping small businesses grow with simple AI tools",
  audience: "Small business owners",
  objective: "traffic",
  duration: 30,
  tone: "bold",
  voice: "female",
  platform: "youtube",
  notes: "",
  provider: "auto",
};

const clean = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
const choice = <T extends string>(value: string | undefined, values: readonly T[], fallback: T): T => values.includes(value as T) ? (value as T) : fallback;
const trimTo = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

/** Runtime validation for the local edition, which does not go through Pydantic. */
export function normalizeVideoRequest(input: Partial<VideoPlanRequest> = {}): VideoPlanRequest {
  const duration = Number(input.duration);
  return {
    topic: clean(input.topic).slice(0, 300) || DEFAULT_VIDEO_REQUEST.topic,
    audience: clean(input.audience).slice(0, 200) || DEFAULT_VIDEO_REQUEST.audience,
    objective: choice(input.objective, ["traffic", "leads", "brand", "education"] as const, "traffic"),
    duration: (duration === 45 || duration === 60 ? duration : 30) as 30 | 45 | 60,
    tone: choice(input.tone, ["bold", "friendly", "educational"] as const, "bold"),
    voice: choice(input.voice, ["female", "male"] as const, "female"),
    platform: choice(input.platform, ["youtube", "instagram", "tiktok", "facebook"] as const, "youtube"),
    notes: clean(input.notes).slice(0, 1000),
    provider: choice(input.provider, ["auto", "openai", "anthropic", "both", "builtin"] as const, "auto"),
  };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** A production script, not just a collection of unrelated AI prompts. */
export function scriptText(plan: VideoPlan): string {
  const scenes = plan.scenes.map((scene, index) => [
    `SCENE ${index + 1} · ${clock(scene.start)}–${clock(scene.end)} · ${scene.title}`,
    `Visual: ${scene.visual_prompt}`,
    `Narration: ${scene.narration}`,
    `Caption: ${scene.caption}`,
    `Transition: ${scene.transition}`,
  ].join("\n"));
  return [
    plan.title,
    `Format: 9:16 · ${plan.duration} seconds · American English (${plan.voice} narration)`,
    `Hook: ${plan.hook}`,
    "",
    ...scenes,
    "",
    `Call to action: ${plan.cta}`,
    `Description: ${plan.description}`,
    `Hashtags: ${plan.hashtags.map((tag) => `#${tag}`).join(" ")}`,
    "",
    "Review all claims and visual rights before publishing. No view count is guaranteed.",
  ].join("\n");
}

export function withCurrentScript(plan: VideoPlan): VideoPlan {
  return { ...plan, script: scriptText(plan) };
}

const srtTime = (seconds: number) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
};

/** Keep captions short enough to read on a phone, while preserving every spoken word. */
function captionChunks(text: string, max = 42): string[] {
  const words = clean(text).split(" ").filter(Boolean);
  const chunks: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && `${line} ${word}`.length > max) {
      chunks.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) chunks.push(line);
  return chunks.length ? chunks : [clean(text) || "…"];
}

export function planSrt(plan: VideoPlan): string {
  const cues: string[] = [];
  let number = 1;
  for (const scene of plan.scenes) {
    const chunks = captionChunks(scene.narration || scene.caption);
    const span = Math.max(0.1, scene.end - scene.start);
    chunks.forEach((chunk, index) => {
      const start = scene.start + (span * index) / chunks.length;
      const end = scene.start + (span * (index + 1)) / chunks.length;
      cues.push(`${number++}\n${srtTime(start)} --> ${srtTime(end)}\n${chunk}\n`);
    });
  }
  return cues.join("\n");
}

const CALL_TO_ACTION = {
  traffic: "Watch the full walkthrough and follow for practical business tips.",
  leads: "Comment with your biggest business bottleneck so we can plan the next video.",
  brand: "Save this for your next work session and share it with one business owner.",
  education: "Follow for more practical business explainers, one clear idea at a time.",
} as const;

const TAGS = {
  traffic: "videomarketing",
  leads: "smallbusiness",
  brand: "brandbuilding",
  education: "businesstips",
} as const;

/**
 * A useful offline draft. It is deliberately labelled as built-in: this is a template,
 * not a claim that a remote AI model or a video renderer has been called.
 */
export function createBuiltinVideoPlan(input: Partial<VideoPlanRequest> = {}): VideoPlan {
  const request = normalizeVideoRequest(input);
  const { topic, audience, duration, objective, voice } = request;
  const beats = [
    {
      title: "Open with the question",
      narration: `What is the first step ${audience} should take with ${topic}?`,
      caption: "What’s the first step?",
      visual_prompt: `Vertical 9:16 close-up of a notebook and laptop on a clean desk, dramatic side light, shallow depth of field, room for bold captions, no readable brand logos.`,
    },
    {
      title: "Name the bottleneck",
      narration: `Trying to do everything at once can keep good ideas stuck for ${audience}.`,
      caption: "Don’t do everything at once.",
      visual_prompt: `Vertical 9:16 top-down shot of a tidy workspace with one task card highlighted, soft cinematic lighting, subtle motion, no text in the image.`,
    },
    {
      title: "Choose one problem",
      narration: `Choose one customer problem you can solve clearly, and write down the result you want.`,
      caption: "Choose one clear problem.",
      visual_prompt: `Vertical 9:16 shot of a person writing one clear goal in a notebook, warm natural light, clean composition, space for captions.`,
    },
    {
      title: "Simplify one task",
      narration: `Pick one repetitive task and simplify it with a tool you already trust.`,
      caption: "Simplify one repetitive task.",
      visual_prompt: `Vertical 9:16 animated dashboard with a single workflow connecting three simple steps, purple and blue accents, no invented performance numbers.`,
    },
    {
      title: "Take one action",
      narration: `Write down one action you can finish today, then remove one step that is slowing you down.`,
      caption: "Take one action today.",
      visual_prompt: `Vertical 9:16 shot of a checklist with one checkbox being marked, crisp modern lighting, dynamic but uncluttered composition.`,
    },
    {
      title: "End with a clear next step",
      narration: requestCallToAction(objective),
      caption: "What will you try first?",
      visual_prompt: `Vertical 9:16 closing shot of the notebook and laptop, soft purple glow, generous space for the call to action and captions.`,
    },
  ];
  const lengths = duration === 30 ? [3, 7, 8, 8, 4] : duration === 45 ? [4, 8, 10, 10, 8, 5] : [5, 10, 12, 12, 11, 10];
  const indexes = duration === 30 ? [0, 1, 2, 3, 5] : [0, 1, 2, 3, 4, 5];
  const transitions = ["cut", "whip pan", "zoom in", "match cut", "push in", "fade out"];
  let start = 0;
  const scenes: VideoScene[] = indexes.map((beat, index) => {
    const end = index === lengths.length - 1 ? duration : start + lengths[index];
    const item = beats[beat];
    const scene: VideoScene = {
      start,
      end,
      title: trimTo(item.title, 120),
      visual_prompt: trimTo(item.visual_prompt, 500),
      narration: trimTo(item.narration, 500),
      caption: trimTo(item.caption, 160),
      transition: trimTo(transitions[index], 40),
    };
    start = end;
    return scene;
  });
  const words = `${topic} ${audience}`.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const stop = new Set(["the", "and", "for", "with", "your", "your", "how", "what", "this", "that", "from", "have", "into"]);
  const tags = [...new Set([
    "business",
    TAGS[objective],
    ...words.filter((word) => word.length > 3 && !stop.has(word)).map((word) => word.replace(/[^a-z0-9]/g, "").slice(0, 40)),
  ])].slice(0, 7);
  const base: VideoPlan = {
    title: trimTo(`${topic}: a practical guide`, 100),
    hook: trimTo(`The first step for ${audience}`, 80),
    duration,
    scenes,
    description: trimTo(`A ${duration}-second business short for ${audience}. ${topic}. Save this for your next work session.`, 1000),
    hashtags: tags,
    cta: requestCallToAction(objective),
    language: "en-US",
    voice,
    source: "builtin",
    source_label: "Built-in draft",
    note: "Built-in draft. Connect an AI provider in the server edition for a personalized script.",
    script: "",
  };
  return withCurrentScript(base);
}

function requestCallToAction(objective: VideoPlanRequest["objective"]): string {
  return CALL_TO_ACTION[objective] ?? CALL_TO_ACTION.traffic;
}
