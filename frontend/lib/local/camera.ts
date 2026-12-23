/** Where the vertical crop looks at each moment. A port of _camera() in backend/app/media/reframe.py. */
export const SAMPLE_FPS = 5;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export function rolling(vals: (number | null)[], k: number): (number | null)[] {
  return vals.map((_, i) => {
    const win = vals.slice(Math.max(0, i - k), i + k + 1).filter((v) => v !== null);
    return win.length ? median(win) : null;
  });
}
type P = [number, number];
/** Drop points that lie on a straight line between their neighbours. */
function simplify(pts: P[], eps = 0.002): P[] {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [t0, x0] = out[out.length - 1], [t1, x1] = pts[i], [t2, x2] = pts[i + 1];
    if (Math.abs(x0 + ((x2 - x0) * (t1 - t0)) / Math.max(t2 - t0, 1e-6) - x1) > eps || Math.abs(x2 - x1) > eps) out.push(pts[i]);
  }
  return [...out, pts[pts.length - 1]];
}
/** Holds still until the subject moves meaningfully, then eases over, and jumps at hard cuts. */
export function camera(times: number[], raw: (number | null)[], cuts: boolean[], cropFrac: number): P[] {
  const bounds = [0, ...cuts.flatMap((c, i) => (c ? [i] : [])), times.length];
  const path: P[] = [];
  let lastX = 0.5;
  for (let s = 0; s + 1 < bounds.length; s++) {
    const a = bounds[s], b = bounds[s + 1];
    if (a >= b) continue;
    const shot = rolling(raw.slice(a, b), 2);
    const known = shot.filter((v) => v !== null);
    let cam = known.length ? median(known.slice(0, SAMPLE_FPS * 2)) : a === 0 ? lastX : 0.5;
    const dead = Math.max(0.03, cropFrac * 0.18);
    let moving = false;
    const pts: P[] = [[r(times[a], 3), cam]];
    for (let i = 1; i < b - a; i++) {
      const x = shot[i];
      if (x !== null) {
        if (Math.abs(x - cam) > dead) moving = true;
        if (moving) { cam += (x - cam) * 0.28; moving = Math.abs(x - cam) > dead * 0.25; }
      }
      pts.push([r(times[a + i], 3), cam]);
    }
    path.push(...simplify(pts));
    lastX = cam;
  }
  const lo = cropFrac / 2, hi = 1 - cropFrac / 2;
  return path.map(([t, x]) => [t, r(lo < hi ? Math.min(Math.max(x, lo), hi) : 0.5, 4)]);
}
