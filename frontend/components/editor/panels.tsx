"use client";
import { Minus, Plus, RotateCcw, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { chunkWords, hasDevanagari, retime } from "@/lib/captions";
import { clock } from "@/lib/format";
import type { Animation, Font, FullClip, Music, Style, Word } from "@/lib/types";
import { Button, Empty, Field, IconButton, Notice, Segmented, Slider, Switch, cx, useFeedback } from "@/components/ui";
import { SrtLink } from "@/components/srt-link";
import type { Draft, DraftApi, Edit } from "./draft";
import { useTime, type Player } from "./player";

type P = { clip: FullClip; draft: Draft; edit: Edit; player: Player };
const r1 = (n: number) => Math.round(n * 10) / 10;
const MIN = 3, MAX = 180;
const set = <K extends keyof Style>(draft: Draft, edit: Edit, key: K) => (patch: Partial<Style[K]>, group?: string) => edit({ style: { ...draft.style, [key]: { ...draft.style[key], ...patch } } }, group ?? `${key}:${Object.keys(patch)[0]}`);

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <label className="flex min-h-11 items-center justify-between gap-3 text-[15px]">{label}<input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-14" /></label>;
}

export function TrimPanel({ clip, draft, edit, player }: P) {
  const dur = clip.project.duration;
  const { start, end } = draft;
  const [view, setView] = useState<[number, number] | null>(null);
  const [a, b] = view ?? [Math.max(0, start - 20), Math.min(dur, end + 20)];
  const t = useTime(player);
  const pct = (v: number) => `${((v - a) / (b - a)) * 100}%`;
  const move = (which: "start" | "end", v: number) => {
    v = r1(v);
    const next = which === "start" ? Math.max(0, end - MAX, Math.min(v, end - MIN)) : Math.min(dur, start + MAX, Math.max(v, start + MIN));
    edit({ [which]: r1(next) > dur ? dur : r1(next) }, which);
    player.pause();
    player.seek(which === "start" ? next : Math.max(start, next - 0.1));
  };
  const drag = (which: "start" | "end" | "play") => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); setView([a, b]); player.pause(); if (which === "play") at(e); },
    onPointerMove: (e: React.PointerEvent) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) at(e); },
    onPointerUp: () => setView(null), onPointerCancel: () => setView(null),
  });
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.closest("[data-strip]")!.getBoundingClientRect();
    const v = a + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (b - a);
    const which = (e.currentTarget as HTMLElement).dataset.h as "start" | "end" | undefined;
    if (which) move(which, v); else player.seek(Math.min(end - 0.05, Math.max(start, v)));
  };
  const handle = (which: "start" | "end") => (
    <div role="slider" tabIndex={0} aria-label={which === "start" ? "Clip start" : "Clip end"} aria-valuemin={0} aria-valuemax={dur} aria-valuenow={draft[which]} aria-valuetext={clock(draft[which], true)} data-h={which} {...drag(which)}
      onKeyDown={(e) => { const d = { ArrowLeft: -0.1, ArrowRight: 0.1, PageDown: -1, PageUp: 1 }[e.key]; if (d) { e.preventDefault(); move(which, draft[which] + d * (e.shiftKey ? 10 : 1)); } }}
      className={cx("absolute inset-y-0 z-10 grid w-11 cursor-ew-resize touch-none place-items-center", which === "start" ? "-translate-x-[calc(50%+6px)]" : "-translate-x-[calc(50%-6px)]")} style={{ left: pct(draft[which]) }}>
      <span className={cx("grid h-full w-3 place-items-center bg-accent", which === "start" ? "rounded-l-md" : "rounded-r-md")}><span className="h-5 w-0.5 rounded bg-white/80" /></span>
    </div>
  );
  const nudge = (which: "start" | "end") => (
    <div>
      <p className="mb-1.5 text-sm font-medium">{which === "start" ? "Start" : "End"}</p>
      <div className="flex items-center rounded-xl border border-line bg-raised"><IconButton label={`Move ${which} back 0.1 seconds`} className="size-11" onClick={() => move(which, draft[which] - 0.1)}><Minus className="size-4" /></IconButton><span className="flex-1 text-center tabular-nums">{clock(draft[which], true)}</span><IconButton label={`Move ${which} forward 0.1 seconds`} className="size-11" onClick={() => move(which, draft[which] + 0.1)}><Plus className="size-4" /></IconButton></div>
      <Button size="sm" variant="ghost" className="mt-1 w-full" onClick={() => { const now = player.clock.t; move(which, now); }}>Set to current frame</Button>
    </div>
  );
  return (
    <div className="space-y-6">
      <div>
        <div data-strip className="relative mx-3 h-16 touch-none rounded-lg bg-raised" {...drag("play")}>
          <div className="absolute inset-y-0 border-y-2 border-accent bg-accent-soft" style={{ left: pct(start), width: `${((end - start) / (b - a)) * 100}%` }} />
          {t >= a && t <= b && <div className="pointer-events-none absolute inset-y-0 z-20 w-0.5 -translate-x-1/2 bg-ink" style={{ left: pct(t) }} />}
          {handle("start")}{handle("end")}
        </div>
        <div className="mx-3 mt-1.5 flex justify-between text-xs text-faint tabular-nums"><span>{clock(a)}</span><span className="text-sm text-ink">{(end - start).toFixed(1)} seconds</span><span>{clock(b)}</span></div>
      </div>
      <div className="grid grid-cols-2 gap-4">{nudge("start")}{nudge("end")}</div>
      <div><p className="mb-1.5 text-sm font-medium">Length from the start point</p><div className="flex gap-2">{[15, 30, 45, 60].map((n) => <Button key={n} size="sm" className="flex-1" disabled={start + n > dur} onClick={() => edit({ end: r1(start + n) })}>{n}s</Button>)}</div></div>
      {clip.reason && <div className="border-t border-line pt-5"><p className="text-sm font-medium">Why this moment{clip.score != null && `: ${clip.score} out of 100`}</p><p className="mt-1.5 leading-relaxed text-muted">{clip.reason}</p></div>}
    </div>
  );
}

export function CaptionsPanel({ clip, draft, edit, player, api: d }: P & { api: DraftApi }) {
  const { fail, ok, confirm } = useFeedback();
  const [mode, setMode] = useState<"text" | "stars">("text");
  const t = useTime(player);
  const { words, start, end } = draft;
  const lines = useMemo(() => chunkWords(words.filter((w) => w.e > start && w.s < end), draft.style.captions.max_words), [words, start, end, draft.style.captions.max_words]);
  const replace = (old: Word[], next: Word[]) => edit({ words: words.flatMap((w) => (w === old[0] ? next : old.includes(w) ? [] : [w])) });
  const reset = async () => {
    if (!(await confirm({ title: "Restore the original captions?", body: "Your caption text edits and highlights in this clip are replaced by the transcript. You can undo it.", action: "Restore" }))) return;
    if (!(await d.flush())) return;
    try { d.adopt(await api<FullClip>(`/clips/${clip.id}/captions/reset`, { method: "POST" }), true); ok("Captions restored."); } catch (e) { fail(e); }
  };
  const now = Math.min(Math.max(t, start), end);
  const space = !words.some((w) => w.s < now + 0.5 && w.e > now) && end - now > 0.5;
  const add = () => { const next = words.find((w) => w.s >= now)?.s ?? end; edit({ words: [...words, { w: "New", s: r1(now), e: Math.min(next, end, r1(now) + 2), k: false }].sort((x, y) => x.s - y.s) }); };
  return (
    <div className="space-y-4">
      <Switch label="Show captions" checked={draft.style.captions.enabled} onChange={(enabled) => set(draft, edit, "captions")({ enabled })} />
      {lines.length > 0 && <Segmented label="What to change" value={mode} onChange={setMode} options={[{ value: "text", label: "Edit text" }, { value: "stars", label: "Highlight keywords" }]} />}
      {lines.length ? (
        <ol className="space-y-1.5">
          {lines.map((l) => {
            const on = t >= l[0].s - 0.02 && t < l[l.length - 1].e + 0.1;
            const text = l.map((w) => w.w).join(" ");
            return (
              <li key={l[0].s} className={cx("flex items-center gap-2 rounded-xl pl-2 transition-colors", on && "bg-accent-soft")}>
                <button type="button" onClick={() => player.seek(Math.max(start, l[0].s))} className="min-h-11 w-12 shrink-0 text-left text-sm text-accent-ink tabular-nums" aria-label={`Go to ${clock(l[0].s - start, true)}`}>{clock(Math.max(0, l[0].s - start), true)}</button>
                {mode === "text" ? (
                  <><input key={text} aria-label={`Caption at ${clock(l[0].s - start, true)}`} defaultValue={text} onFocus={() => { player.pause(); player.seek(Math.max(start, l[0].s + 0.02)); }} onBlur={(e) => { if (e.target.value.trim() !== text) replace(l, retime(l, e.target.value)); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = text; e.currentTarget.blur(); } }} className="min-h-11 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 hover:border-line focus:border-accent focus:bg-raised focus:outline-none" />
                    <IconButton label={`Delete “${text}”`} onClick={() => replace(l, [])}><Trash2 className="size-4" /></IconButton></>
                ) : (
                  <div className="flex flex-wrap gap-1.5 py-1.5">{l.map((w) => <button key={w.s} type="button" aria-pressed={w.k} onClick={() => edit({ words: words.map((x) => (x === w ? { ...x, k: !x.k } : x)) })} className={cx("inline-flex min-h-9 items-center gap-1 rounded-lg border px-2.5 text-[15px]", w.k ? "border-warn/50 bg-warn-soft text-warn" : "border-line hover:border-line-strong")}>{w.k && <Star className="size-3 fill-current" aria-hidden />}{w.w}</button>)}</div>
                )}
              </li>
            );
          })}
        </ol>
      ) : <Empty title="No captions in this clip">Nobody speaks here, or the transcript has no words for this part. You can add lines yourself at the current frame.</Empty>}
      <div className="flex flex-wrap gap-2 pt-2"><Button size="sm" onClick={add} disabled={!space} title={space ? undefined : "Move the player to a moment without captions first"}><Plus className="size-4" aria-hidden />Add line at {clock(now - start, true)}</Button><Button size="sm" onClick={reset}><RotateCcw className="size-4" aria-hidden />Restore original</Button><SrtLink path={`/clips/${clip.id}/captions.srt`} title={clip.title} /></div>
    </div>
  );
}

const looks: { name: string; s: Partial<Style["captions"]> }[] = [
  { name: "Bold pop", s: { font: "montserrat", size: 78, color: "#FFFFFF", active_color: "#B794FF", keyword_color: "#FFD84D", outline_color: "#000000", outline: 6, uppercase: true, max_words: 4, animation: "pop" } },
  { name: "Clean", s: { font: "inter", size: 64, color: "#FFFFFF", active_color: "#FFFFFF", keyword_color: "#8FE3FF", outline_color: "#000000", outline: 3, uppercase: false, max_words: 6, animation: "none" } },
  { name: "Punch", s: { font: "anton", size: 112, color: "#FFFFFF", active_color: "#FFE600", keyword_color: "#FF5A5A", outline_color: "#000000", outline: 7, uppercase: true, max_words: 2, animation: "pop" } },
  { name: "Comic", s: { font: "bangers", size: 96, color: "#FFF6D6", active_color: "#FF7A45", keyword_color: "#5CF2B8", outline_color: "#1A0E2E", outline: 8, uppercase: true, max_words: 3, animation: "highlight" } },
  { name: "Typed", s: { font: "poppins", size: 66, color: "#FFFFFF", active_color: "#FFFFFF", keyword_color: "#FFD84D", outline_color: "#000000", outline: 4, uppercase: false, max_words: 6, animation: "reveal" } },
];
export function StylePanel({ draft, edit, fonts }: P & { fonts?: Font[] }) {
  const s = draft.style.captions, up = set(draft, edit, "captions");
  const hindi = hasDevanagari(draft.words.map((w) => w.w).join(" "));
  return (
    <div className="space-y-5">
      <div className="no-bar -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-wrap lg:px-0">
        {looks.map((l) => { const on = Object.entries(l.s).every(([k, v]) => s[k as keyof typeof s] === v); return (
          <button key={l.name} type="button" aria-pressed={on} onClick={() => up(l.s, "look" + l.name)} className={cx("grid h-20 w-24 shrink-0 place-items-center rounded-xl border bg-[#25222e] transition-colors", on ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong")}>
            <span style={{ fontFamily: `"vc-${l.s.font}"`, color: l.s.color, fontSize: (l.s.size ?? 70) / 4.6, WebkitTextStroke: `${(l.s.outline ?? 4) / 3}px ${l.s.outline_color}`, paintOrder: "stroke fill", textTransform: l.s.uppercase ? "uppercase" : undefined }}>{l.name.split(" ")[0]} <span style={{ color: l.s.animation === "none" || l.s.animation === "reveal" ? l.s.keyword_color : l.s.active_color }}>it</span></span>
          </button>); })}
      </div>
      <Field label="Font" hint={hindi && !["poppins", "devanagari"].includes(s.font) ? "This font has no Hindi letters, so Noto Devanagari is used for this clip." : undefined}>{(id) => <select id={id} className="field" value={s.font} onChange={(e) => up({ font: e.target.value })}>{(fonts ?? [{ id: s.font, label: s.font }]).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>}</Field>
      <Field label="Animation">{(id) => <select id={id} className="field" value={s.animation} onChange={(e) => up({ animation: e.target.value as Animation })}><option value="pop">Pop the spoken word</option><option value="highlight">Colour the spoken word</option><option value="reveal">Reveal word by word</option><option value="none">No animation</option></select>}</Field>
      <Slider label="Size" value={s.size} min={32} max={160} onChange={(size) => up({ size })} />
      <Slider label="Height on screen" value={Math.round(100 - s.position * 100)} min={8} max={92} format={(v) => `${v}% from bottom`} onChange={(v) => up({ position: (100 - v) / 100 })} />
      <Slider label="Words at a time" value={s.max_words} min={1} max={8} onChange={(max_words) => up({ max_words })} />
      <Slider label="Outline" value={s.outline} min={0} max={14} onChange={(outline) => up({ outline })} />
      <Switch label="Capital letters" checked={s.uppercase} onChange={(uppercase) => up({ uppercase })} />
      <div className="grid grid-cols-2 gap-x-6"><ColorField label="Text" value={s.color} onChange={(color) => up({ color })} /><ColorField label="Spoken word" value={s.active_color} onChange={(active_color) => up({ active_color })} /><ColorField label="Keywords" value={s.keyword_color} onChange={(keyword_color) => up({ keyword_color })} /><ColorField label="Outline" value={s.outline_color} onChange={(outline_color) => up({ outline_color })} /></div>
    </div>
  );
}

export function FramePanel({ clip, draft, edit }: P) {
  const s = draft.style.layout, up = set(draft, edit, "layout");
  const r = clip.reframe;
  const covered = r && draft.start >= r.start - 0.05 && draft.end <= r.end + 0.05;
  const narrow = clip.project.width / clip.project.height <= 9 / 16 + 0.01;
  const modes = [["track", "Follow the speaker", "Keeps faces in frame and moves when they move."], ["center", "Centre", "Always shows the middle of the picture."], ["manual", "Choose the position", "You decide which part is visible."], ["fit", "Whole picture", "Shows everything, with a blurred background."]] as const;
  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Framing" className="grid gap-2 sm:grid-cols-2">{modes.map(([m, l, h]) => <button key={m} type="button" role="radio" aria-checked={s.mode === m} onClick={() => up({ mode: m })} className={cx("rounded-xl border p-3.5 text-left transition-colors", s.mode === m ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong")}><span className="block font-medium">{l}</span><span className="mt-0.5 block text-sm text-muted">{h}</span></button>)}</div>
      {s.mode === "track" && !narrow && !covered && <Notice>The camera path is worked out during export. Until then this preview shows the centre. Use “Rendered” above the video to see it now.</Notice>}
      {s.mode === "track" && covered && r.coverage < 0.15 && <Notice>{r.method === "center" ? "No face or movement was found to follow, so the picture stays centred." : "Few faces were found, so the camera follows movement instead."} You can choose the position yourself.</Notice>}
      {s.mode === "manual" && !narrow && <Slider label="Left to right" value={Math.round(s.x * 100)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => up({ x: v / 100 })} />}
      {(s.mode === "manual" || s.mode === "track") && (s.zoom > 1 || narrow) && <Slider label="Top to bottom" value={Math.round(s.y * 100)} min={0} max={100} format={(v) => `${v}%`} onChange={(v) => up({ y: v / 100 })} />}
      {s.mode !== "fit" && <Slider label="Zoom" value={s.zoom} min={1} max={2.5} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(zoom) => up({ zoom })} />}
      {s.mode !== "fit" && Math.min(clip.project.height, (clip.project.width * 16) / 9) / s.zoom < 700 && <Notice tone="warn">This crop has little detail, so the export will be 720×1280 instead of 1080×1920.</Notice>}
    </div>
  );
}

export function ExtrasPanel({ draft, edit }: P) {
  const { hook, progress_bar: bar, watermark: wm } = draft.style;
  const h = set(draft, edit, "hook"), b = set(draft, edit, "progress_bar"), w = set(draft, edit, "watermark");
  return (
    <div className="divide-y divide-line [&>section]:py-4 [&>section:first-child]:pt-0">
      <section className="space-y-4"><Switch label="Title at the start" checked={hook.enabled} onChange={(enabled) => h({ enabled })} />
        {hook.enabled && <><Field label="Title text">{(id) => <textarea id={id} rows={2} className="field" maxLength={120} value={hook.text} placeholder="Nobody told me this about saving" onChange={(e) => h({ text: e.target.value })} />}</Field>
          <Slider label="Shown for" value={hook.seconds} min={1} max={10} step={0.5} format={(v) => `${v} seconds`} onChange={(seconds) => h({ seconds })} /><Slider label="Size" value={hook.size} min={28} max={130} onChange={(size) => h({ size })} /><Slider label="Height on screen" value={Math.round(100 - hook.position * 100)} min={10} max={95} format={(v) => `${v}% from bottom`} onChange={(v) => h({ position: (100 - v) / 100 })} />
          <div className="grid grid-cols-2 gap-x-6"><ColorField label="Text" value={hook.color} onChange={(color) => h({ color })} /><ColorField label="Background" value={hook.background} onChange={(background) => h({ background })} /></div></>}
      </section>
      <section className="space-y-3"><Switch label="Progress bar" checked={bar.enabled} onChange={(enabled) => b({ enabled })} />
        {bar.enabled && <><Segmented label="Progress bar position" value={bar.position} onChange={(position) => b({ position })} options={[{ value: "top", label: "Top" }, { value: "bottom", label: "Bottom" }]} /><ColorField label="Colour" value={bar.color} onChange={(color) => b({ color })} /></>}
      </section>
      <section className="space-y-4"><Switch label="Watermark" checked={wm.enabled} onChange={(enabled) => w({ enabled })} />
        {wm.enabled && <><Field label="Watermark text">{(id) => <input id={id} className="field" maxLength={60} placeholder="@yourname" value={wm.text} onChange={(e) => w({ text: e.target.value })} />}</Field><Field label="Corner">{(id) => <select id={id} className="field" value={wm.corner} onChange={(e) => w({ corner: e.target.value as typeof wm.corner })}><option value="top-left">Top left</option><option value="top-right">Top right</option><option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option></select>}</Field><Slider label="Opacity" value={wm.opacity} min={0.1} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(opacity) => w({ opacity })} /></>}
      </section>
    </div>
  );
}

export function SoundPanel({ clip, draft, edit, music }: P & { music?: Music[] }) {
  const s = draft.style.audio, up = set(draft, edit, "audio");
  return (
    <div className="space-y-5">
      {!clip.project.has_audio && <Notice>This video has no sound of its own. You can still add music.</Notice>}
      <Switch label="Even out the volume" hint="Exports at -14 LUFS, the level social platforms play at." checked={s.normalize} onChange={(normalize) => up({ normalize })} />
      <Field label="Background music" hint={<Link href="/music" className="text-accent-ink hover:underline">{music?.length ? "Manage your music" : "Add music you have a licence for"}</Link>}>{(id) => <select id={id} className="field" value={s.music_id ?? ""} onChange={(e) => up({ music_id: e.target.value || null })}><option value="">No music</option>{music?.map((m) => <option key={m.id} value={m.id}>{m.name} ({clock(m.duration)})</option>)}</select>}</Field>
      {s.music_id && <><Slider label="Music volume" value={s.music_volume} min={0} max={1} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(music_volume) => up({ music_volume })} /><Switch label="Lower music while someone speaks" hint="Heard in the rendered preview and the export." checked={s.duck} onChange={(duck) => up({ duck })} /></>}
    </div>
  );
}
