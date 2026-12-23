"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/** Playback position in source-video seconds. Kept outside React state, so only what shows it re-renders on each frame. */
class Clock {
  t = 0;
  private subs = new Set<() => void>();
  set(t: number) { if (t !== this.t) { this.t = t; this.subs.forEach((f) => f()); } }
  sub = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = () => this.t;
}
export const useTime = (p: Player) => useSyncExternalStore(p.clock.sub, p.clock.get, () => 0);

export type Player = { clock: Clock; video: React.RefObject<HTMLVideoElement | null>; music: React.RefObject<HTMLAudioElement | null>; playing: boolean; toggle: () => void; pause: () => void; seek: (t: number) => void };

export function usePlayer(start: number, end: number, volume: number): Player {
  const video = useRef<HTMLVideoElement>(null);
  const music = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [clock] = useState(() => { const c = new Clock(); c.t = start; return c; });
  const range = useRef({ start, end });
  useEffect(() => { range.current = { start, end }; }, [start, end]);

  useEffect(() => { if (music.current) music.current.volume = volume; }, [volume]);

  const actions = useMemo(() => {
    const syncMusic = (t: number) => { const m = music.current; if (m && m.duration) m.currentTime = Math.max(0, t - range.current.start) % m.duration; };
    const seek = (t: number) => { clock.set(t); if (video.current) video.current.currentTime = t; syncMusic(t); };
    const pause = () => { video.current?.pause(); music.current?.pause(); setPlaying(false); };
    const toggle = () => {
      const v = video.current;
      if (!v) return;
      if (!v.paused) return pause();
      const { start: a, end: b } = range.current;
      if (clock.t < a - 0.05 || clock.t >= b - 0.05) seek(a);
      v.play().then(() => { syncMusic(v.currentTime); music.current?.play().catch(() => undefined); setPlaying(true); }).catch(() => setPlaying(false));
    };
    return { seek, pause, toggle };
  }, [clock]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (!v || v.paused) return actions.pause();
      if (v.currentTime >= range.current.end) { actions.pause(); actions.seek(range.current.start); return; }
      clock.set(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, clock, actions]);

  return useMemo(() => ({ clock, video, music, playing, ...actions }), [clock, playing, actions]);
}
