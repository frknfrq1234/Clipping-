"use client";

import { Copy, Download, Lightbulb, Play, Sparkles, Square, WandSparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, Field, Modal, Notice, PageHeader, Segmented, useFeedback } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { BROWSER, fileName } from "@/lib/edition";
import { clock } from "@/lib/format";
import type { VideoPlan, VideoPlanRequest } from "@/lib/types";
import { DEFAULT_VIDEO_REQUEST, createBuiltinVideoPlan, planSrt, withCurrentScript } from "@/lib/video-generator";

type SceneField = "title" | "visual_prompt" | "narration" | "caption" | "transition";

const COLORS = [
  "radial-gradient(circle at 75% 15%, #8b5cf6 0, transparent 45%), linear-gradient(145deg, #17122b, #321b59 55%, #0d1424)",
  "radial-gradient(circle at 20% 20%, #0ea5e9 0, transparent 42%), linear-gradient(145deg, #101b2d, #123c52 55%, #17122b)",
  "radial-gradient(circle at 80% 25%, #f59e0b 0, transparent 38%), linear-gradient(145deg, #271b17, #573021 55%, #17122b)",
  "radial-gradient(circle at 25% 25%, #10b981 0, transparent 42%), linear-gradient(145deg, #102a25, #164c3d 55%, #17122b)",
  "radial-gradient(circle at 75% 20%, #ec4899 0, transparent 40%), linear-gradient(145deg, #2b1426, #572044 55%, #17122b)",
  "radial-gradient(circle at 25% 20%, #a78bfa 0, transparent 42%), linear-gradient(145deg, #17122b, #302052 55%, #0d1424)",
];

function matchesGender(voice: SpeechSynthesisVoice, gender: "female" | "male") {
  const name = voice.name.toLowerCase();
  if (gender === "female") return /female|woman|zira|salli|samantha|victoria|karen|moira|tessa|fiona|serena|allison|ava|susan/.test(name);
  return !/female|woman/.test(name) && /(^|[\s_-])male($|[\s_-])|david|mark|george|james|guy|daniel|alex|fred|arthur|oliver/.test(name);
}

function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function GeneratePage() {
  const { ok, fail } = useFeedback();
  const [form, setForm] = useState<VideoPlanRequest>(DEFAULT_VIDEO_REQUEST);
  const [plan, setPlan] = useState<VideoPlan>(() => createBuiltinVideoPlan(DEFAULT_VIDEO_REQUEST));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [voiceFallback, setVoiceFallback] = useState(false);

  useEffect(() => () => {
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
  }, []);

  function update<K extends keyof VideoPlanRequest>(key: K, value: VideoPlanRequest[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  const generate = async () => {
    if (form.topic.trim().length < 3) {
      setError("Describe the business idea in at least 3 characters.");
      return;
    }
    setBusy(true);
    setError("");
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    setVoiceFallback(false);
    try {
      const next = await api<VideoPlan>("/video/plan", { json: form });
      setPlan(next);
      setSelected(0);
      setEditing(null);
      ok(next.source === "builtin" ? "Built-in business draft created." : "AI business video plan created.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const updateScene = (field: SceneField, value: string) => {
    if (editing === null) return;
    setPlan((current) => {
      const scenes = current.scenes.map((scene, index) => index === editing ? { ...scene, [field]: value } : scene);
      return withCurrentScript({ ...current, scenes });
    });
  };

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      ok(`${label} copied.`);
    } catch {
      fail(new Error("Your browser blocked copying. Select the text and copy it manually."));
    }
  };

  const playNarration = () => {
    if (speaking) {
      window.speechSynthesis?.cancel();
      setSpeaking(false);
      return;
    }
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      fail(new Error("This browser does not offer speech playback. You can still use the narration script."));
      return;
    }
    const utterance = new SpeechSynthesisUtterance(plan.scenes.map((scene) => scene.narration).join(" "));
    utterance.lang = "en-US";
    const voices = window.speechSynthesis.getVoices();
    const americanVoices = voices.filter((voice) => voice.lang.toLowerCase().replace("_", "-") === "en-us");
    const preferred = americanVoices.find((voice) => matchesGender(voice, plan.voice));
    const english = voices.find((voice) => voice.lang.toLowerCase().startsWith("en"));
    setVoiceFallback(!preferred);
    utterance.voice = preferred ?? americanVoices[0] ?? english ?? null;
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setSpeaking(true);
  };

  const current = plan.scenes[selected] ?? plan.scenes[0];
  const editScene = editing === null ? null : plan.scenes[editing];
  const social = [plan.title, "", plan.description, "", plan.cta, "", plan.hashtags.map((tag) => `#${tag}`).join(" ")].join("\n");

  return (
    <>
      <PageHeader title="AI Video Generator" action={<Badge tone="accent"><Sparkles className="size-3.5" aria-hidden />Business mode</Badge>}>
        Turn a business idea into a 9:16 short with American-English narration, bold captions and an editable storyboard.
      </PageHeader>

      <Notice tone="info" title="A realistic growth plan">
        Built around a strong opening, a clear payoff and a relevant call to action. No AI tool can guarantee thousands of views in one night.
      </Notice>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
        <form className="card space-y-5 p-5" onSubmit={(event) => { event.preventDefault(); if (!busy) generate(); }}>
          <div><h2 className="font-semibold">1. Tell us the idea</h2><p className="mt-1 text-sm text-muted">We&apos;ll turn it into a scene-by-scene production plan.</p></div>
          <Field label="What is your business about?" hint="Be specific; this becomes the subject of the video.">{(id) => <textarea id={id} className="field min-h-24 resize-y" rows={3} maxLength={300} value={form.topic} onChange={(event) => update("topic", event.target.value)} placeholder="e.g. Helping local restaurants get more online orders" />}</Field>
          <Field label="Who is it for?">{(id) => <input id={id} className="field" maxLength={200} value={form.audience} onChange={(event) => update("audience", event.target.value)} />}</Field>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <Field label="Goal">{(id) => <select id={id} className="field" value={form.objective} onChange={(event) => update("objective", event.target.value as VideoPlanRequest["objective"])}><option value="traffic">Get more viewers</option><option value="leads">Generate leads</option><option value="brand">Grow a brand</option><option value="education">Teach something useful</option></select>}</Field>
            <Field label="Platform">{(id) => <select id={id} className="field" value={form.platform} onChange={(event) => update("platform", event.target.value as VideoPlanRequest["platform"])}><option value="youtube">YouTube Shorts</option><option value="instagram">Instagram Reels</option><option value="tiktok">TikTok</option><option value="facebook">Facebook Reels</option></select>}</Field>
          </div>
          <div><p className="mb-1.5 text-sm font-medium">Length</p><Segmented label="Video length" value={form.duration} onChange={(value) => update("duration", value)} options={[{ value: 30, label: "30 sec" }, { value: 45, label: "45 sec" }, { value: 60, label: "60 sec" }]} /></div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <Field label="Style">{(id) => <select id={id} className="field" value={form.tone} onChange={(event) => update("tone", event.target.value as VideoPlanRequest["tone"])}><option value="bold">Bold & direct</option><option value="friendly">Friendly & practical</option><option value="educational">Educational</option></select>}</Field>
            <Field label="Narration voice" hint="American English (en-US)">{(id) => <select id={id} className="field" value={form.voice} onChange={(event) => update("voice", event.target.value as VideoPlanRequest["voice"])}><option value="female">American English · female</option><option value="male">American English · male</option></select>}</Field>
          </div>
          <Field label="Anything else to include?" hint="Optional context for the scriptwriter.">{(id) => <textarea id={id} className="field min-h-20 resize-y" rows={2} maxLength={1000} value={form.notes} onChange={(event) => update("notes", event.target.value)} placeholder="Mention a product, a customer problem, or a call to action…" />}</Field>
          {!BROWSER && <Field label="Script source" hint="Built-in drafts work without an API key. AI providers use your saved settings.">{(id) => <select id={id} className="field" value={form.provider ?? "auto"} onChange={(event) => update("provider", event.target.value as VideoPlanRequest["provider"])}><option value="auto">AI if connected, otherwise built-in</option><option value="builtin">Built-in draft only</option></select>}</Field>}
          {error && <Notice tone="bad">{error}</Notice>}
          <Button type="submit" variant="primary" busy={busy} className="w-full"><WandSparkles className="size-4" aria-hidden />{busy ? "Writing your storyboard…" : "Generate video plan"}</Button>
          <p className="text-xs leading-relaxed text-faint">Review claims, music and visual rights before publishing. The generator does not publish anything for you.</p>
        </form>

        <div className="min-w-0 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-semibold">2. Review & edit</h2><p className="mt-1 text-sm text-muted">Select a scene, edit the words, then export your production files.</p></div>
            <div className="flex flex-wrap gap-2"><Badge>9:16</Badge><Badge>{plan.duration} sec</Badge><Badge tone={plan.source === "builtin" ? "neutral" : "accent"}>{plan.source_label}</Badge></div>
          </div>

          {plan.note && <Notice tone="warn" title={plan.source_label}>{plan.note}{!BROWSER && <> <Link href="/settings?tab=ai" className="text-accent-ink hover:underline">Open AI settings</Link>.</>}</Notice>}

          {current && <section className="card overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3"><div><h3 className="font-medium">Storyboard preview</h3><p className="mt-0.5 text-xs text-muted">A visual guide, not a rendered MP4</p></div><Badge tone="accent">Scene {selected + 1} of {plan.scenes.length}</Badge></div>
            <div className="grid gap-5 p-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:p-5">
              <div>
                <div className="relative mx-auto aspect-[9/16] w-full max-w-[220px] overflow-hidden rounded-[26px] border border-white/20 shadow-2xl shadow-black/30" style={{ background: COLORS[selected % COLORS.length] }}>
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/10" />
                  <div className="absolute top-3 left-3 rounded-full bg-black/45 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-white uppercase">AI business short</div>
                  <div className="absolute inset-x-4 top-[28%] text-center"><p className="text-2xl leading-tight font-black text-white drop-shadow-lg">{current.caption}</p></div>
                  <div className="absolute inset-x-4 bottom-12 line-clamp-3 rounded-lg bg-black/45 p-2 text-[10px] leading-relaxed text-white/85">{current.visual_prompt}</div>
                  <div className="absolute inset-x-4 bottom-4 h-1 overflow-hidden rounded-full bg-white/25"><div className="h-full rounded-full bg-white" style={{ width: `${((current.end - current.start) / plan.duration) * 100}%` }} /></div>
                </div>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <Button size="sm" disabled={selected === 0} onClick={() => setSelected((value) => Math.max(0, value - 1))}>Previous</Button>
                  <Button size="sm" variant="primary" onClick={playNarration}>{speaking ? <Square className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}{speaking ? "Stop" : "Play narration"}</Button>
                  <Button size="sm" disabled={selected >= plan.scenes.length - 1} onClick={() => setSelected((value) => Math.min(plan.scenes.length - 1, value + 1))}>Next</Button>
                </div>
                <p className={`mt-2 text-center text-xs leading-relaxed ${voiceFallback ? "text-warn" : "text-faint"}`}>{voiceFallback ? "Using the closest available voice. Install or select an en-US voice for a consistent American accent and gender match." : "Voice playback uses your device's en-US voice when available."}</p>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2"><Badge>{clock(current.start)}–{clock(current.end)}</Badge><Button size="sm" onClick={() => setEditing(selected)}>Edit scene</Button></div>
                <h3 className="mt-3 text-lg font-semibold">{current.title}</h3>
                <p className="mt-2 leading-relaxed text-muted">{current.narration}</p>
                <div className="mt-4 rounded-xl border border-line bg-raised p-3"><p className="text-xs font-medium tracking-wide text-faint uppercase">On-screen caption</p><p className="mt-1 font-semibold">{current.caption}</p></div>
                <details className="mt-4 rounded-xl border border-line p-3"><summary className="text-sm font-medium">Visual prompt</summary><p className="mt-2 text-sm leading-relaxed text-muted">{current.visual_prompt}</p></details>
                <div className="mt-4 flex flex-wrap gap-1.5" aria-label="Choose a scene">{plan.scenes.map((scene, index) => <button key={`${scene.start}-${index}`} type="button" aria-label={`Preview scene ${index + 1}`} aria-pressed={index === selected} onClick={() => setSelected(index)} className={`min-h-9 rounded-lg px-2.5 text-xs transition-colors ${index === selected ? "bg-accent text-white" : "bg-raised text-muted hover:text-ink"}`}>{index + 1}</button>)}</div>
              </div>
            </div>
          </section>}

          <section>
            <div className="mb-3 flex items-center justify-between gap-3"><h2 className="font-semibold">Shot list</h2><span className="text-sm text-muted">{plan.scenes.length} scenes · {plan.language}</span></div>
            <div className="grid gap-3 md:grid-cols-2">{plan.scenes.map((scene, index) => <article key={`${scene.start}-${index}`} className={`card p-4 transition-colors ${index === selected ? "border-accent" : ""}`}>
              <div className="flex items-center justify-between gap-2"><button type="button" className="text-left text-sm font-medium text-accent-ink hover:underline" onClick={() => setSelected(index)}>{clock(scene.start)}–{clock(scene.end)} · {scene.title}</button><Button size="sm" variant="ghost" onClick={() => { setSelected(index); setEditing(index); }}>Edit</Button></div>
              <p className="mt-2 text-sm leading-relaxed text-muted">{scene.narration}</p>
              <p className="mt-3 text-sm font-medium">{scene.caption}</p>
            </article>)}</div>
          </section>

          <section className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Social copy & exports</h2><p className="mt-1 text-sm text-muted">Edit the scenes above and the script download updates automatically.</p></div><Button size="sm" onClick={() => copy(social, "Social caption")}><Copy className="size-4" aria-hidden />Copy caption</Button></div>
            <dl className="mt-5 space-y-4 text-sm"><div><dt className="font-medium text-muted">Title</dt><dd className="mt-1 text-[15px]">{plan.title}</dd></div><div><dt className="font-medium text-muted">Description</dt><dd className="mt-1 leading-relaxed">{plan.description}</dd></div><div><dt className="font-medium text-muted">Call to action</dt><dd className="mt-1 leading-relaxed">{plan.cta}</dd></div><div><dt className="font-medium text-muted">Hashtags</dt><dd className="mt-1 break-words text-accent-ink">{plan.hashtags.map((tag) => `#${tag}`).join(" ")}</dd></div></dl>
            <div className="mt-5 flex flex-wrap gap-2"><Button onClick={() => saveFile(fileName(plan.title, ".txt"), plan.script, "text/plain;charset=utf-8")}><Download className="size-4" aria-hidden />Script (.txt)</Button><Button onClick={() => saveFile(fileName(plan.title, ".srt"), planSrt(plan), "application/x-subrip;charset=utf-8")}><Download className="size-4" aria-hidden />Captions (.srt)</Button></div>
            <p className="mt-4 text-sm leading-relaxed text-faint">MP4 rendering needs a separate text-to-video provider. These files are a ready-to-use script and caption package, not a claim that a video was rendered.</p>
          </section>
        </div>
      </div>

      <section className="mt-8 grid gap-3 sm:grid-cols-3">
        {[{ icon: Lightbulb, title: "Earn the first two seconds", text: "Lead with the customer problem, not a long introduction." }, { icon: Sparkles, title: "Make every scene earn its place", text: "Use one clear idea and a readable caption per scene." }, { icon: Copy, title: "Build a consistent channel", text: "Test a relevant niche and publish useful videos repeatedly." }].map(({ icon: Icon, title, text }) => <div key={title} className="card p-4"><Icon className="size-5 text-accent-ink" aria-hidden /><h3 className="mt-3 text-sm font-semibold">{title}</h3><p className="mt-1 text-sm leading-relaxed text-muted">{text}</p></div>)}
      </section>

      <Modal open={editing !== null && !!editScene} onClose={() => setEditing(null)} title={editScene ? `Edit scene ${editing! + 1}` : "Edit scene"} description="Changes are kept in this draft and included in the script and SRT downloads.">
        {editScene && <div className="space-y-4">
          <Field label="Scene title">{(id) => <input id={id} className="field" maxLength={120} value={editScene.title} onChange={(event) => updateScene("title", event.target.value)} />}</Field>
          <Field label="Narration · American English">{(id) => <textarea id={id} className="field min-h-24 resize-y" rows={3} maxLength={500} value={editScene.narration} onChange={(event) => updateScene("narration", event.target.value)} />}</Field>
          <Field label="On-screen caption">{(id) => <textarea id={id} className="field min-h-16 resize-y" rows={2} maxLength={160} value={editScene.caption} onChange={(event) => updateScene("caption", event.target.value)} />}</Field>
          <Field label="Visual prompt">{(id) => <textarea id={id} className="field min-h-24 resize-y" rows={3} maxLength={500} value={editScene.visual_prompt} onChange={(event) => updateScene("visual_prompt", event.target.value)} />}</Field>
          <Field label="Transition">{(id) => <input id={id} className="field" maxLength={40} value={editScene.transition} onChange={(event) => updateScene("transition", event.target.value)} />}</Field>
          <div className="flex justify-end"><Button variant="primary" onClick={() => setEditing(null)}>Done editing</Button></div>
        </div>}
      </Modal>
    </>
  );
}
