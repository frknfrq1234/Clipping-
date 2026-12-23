"use client";
import Link from "next/link";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import { BROWSER } from "@/lib/edition";
import type { Provider } from "@/lib/types";
import { SpeechChoice } from "./speech-choice";
import { Field, Segmented, Slider, cx } from "./ui";

export type ClipOptions = { target_duration: number; clip_count: number; provider: string; focus: string; language?: string | null };
const LENGTHS = [15, 30, 45, 60];
const LANGUAGES = [["en", "English"], ["hi", "Hindi"], ["ur", "Urdu"], ["pa", "Punjabi"], ["bn", "Bengali"], ["mr", "Marathi"], ["ta", "Tamil"], ["te", "Telugu"], ["gu", "Gujarati"], ["ar", "Arabic"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["pt", "Portuguese"], ["ru", "Russian"], ["tr", "Turkish"], ["id", "Indonesian"], ["ja", "Japanese"], ["ko", "Korean"], ["zh", "Chinese"]];

export function ClipOptionsForm({ value: v, onChange, max, speech = true }: { value: ClipOptions; onChange: (v: ClipOptions) => void; max: number; speech?: boolean }) {
  const { data } = useSWR<{ providers: Provider[] }>(BROWSER ? null : "/providers", fetcher);
  const has = (n: string) => !!data?.providers.find((p) => p.name === n)?.configured;
  const both = has("openai") && has("anthropic");
  const any = has("openai") || has("anthropic");
  const custom = !LENGTHS.includes(v.target_duration);
  return (
    <div className="space-y-5">
      <div>
        <p className="mb-1.5 text-sm font-medium" id="len">Clip length</p>
        <Segmented label="Clip length" value={custom ? "custom" : String(v.target_duration)} onChange={(x) => onChange({ ...v, target_duration: x === "custom" ? 90 : Number(x) })} options={[...LENGTHS.map((n) => ({ value: String(n), label: `${n}s` })), { value: "custom", label: "Custom" }]} />
        {custom && <div className="mt-3"><Slider label="Custom length" value={v.target_duration} min={10} max={180} format={(n) => `${n} seconds`} onChange={(n) => onChange({ ...v, target_duration: LENGTHS.includes(n) ? n + 1 : n })} /></div>}
      </div>
      <Slider label="Clips to look for" value={Math.min(v.clip_count, max)} min={1} max={max} format={(n) => `up to ${n}`} onChange={(clip_count) => onChange({ ...v, clip_count })} />
      {BROWSER ? speech && <>
        <Field label="Spoken language" hint="Choose it if you know it. Hindi and Urdu are easily confused.">{(id) => <select id={id} className="field" value={v.language ?? ""} onChange={(e) => onChange({ ...v, language: e.target.value || null })}><option value="">Detect it</option>{LANGUAGES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select>}</Field>
        <SpeechChoice />
      </> : <>
      <Field label="What to look for (optional)" hint={any ? undefined : "Used only when an AI provider is connected."}>
        {(id) => <input id={id} className="field" maxLength={300} placeholder="Funny moments, money advice, the story about Goa" value={v.focus} onChange={(e) => onChange({ ...v, focus: e.target.value })} />}
      </Field>
      <Field label="Analyse with" hint={any ? undefined : <>No AI provider is connected. <Link href="/settings?tab=ai" className="text-accent-ink hover:underline">Add an OpenAI or Claude key</Link> for better picks.</>}>
        {(id) => (
          <select id={id} className={cx("field")} value={v.provider} onChange={(e) => onChange({ ...v, provider: e.target.value })}>
            <option value="">My default</option>
            <option value="openai" disabled={!has("openai")}>OpenAI{has("openai") ? "" : " (not connected)"}</option>
            <option value="anthropic" disabled={!has("anthropic")}>Claude{has("anthropic") ? "" : " (not connected)"}</option>
            <option value="both" disabled={!both}>OpenAI and Claude{both ? "" : " (connect both)"}</option>
            <option value="builtin">Built-in analyser (free)</option>
          </select>
        )}
      </Field></>}
    </div>
  );
}
