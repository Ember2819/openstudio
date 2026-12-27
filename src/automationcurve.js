import { clamp } from './util.js';

export const CURVES = ['linear', 'smooth', 'sine', 'hold', 'stairs', 'smoothStairs', 'pulse', 'wave'];
export const isPeriodic = (curve) => ['stairs', 'smoothStairs', 'pulse', 'wave'].includes(curve);
export const bendable = (curve = 'linear') => ['linear', 'smooth', 'sine'].includes(curve);

export function segments(point) {
  if (!isPeriodic(point.curve)) return 1;
  const count = Number.isInteger(point.cycles) ? clamp(point.cycles, 2, 32) : 4;
  // Each full wave visits both extrema. Finish at the next control point
  // instead of introducing a discontinuity at the end of a sine wave.
  return point.curve === 'wave' || point.curve === 'pulse' ? 2 * count - 1 : count;
}

const smooth = (t) => t * t * (3 - 2 * t);
const sine = (t) => (1 - Math.cos(Math.PI * t)) / 2;

/** Fraction of the change at t. At a discontinuity the value on the left
 * closes the previous audio ramp and the value on the right opens the next. */
export function shapeAt(point, t, before = false) {
  const { curve } = point;
  if (curve === 'hold') return 0;
  if (isPeriodic(curve)) {
    const count = segments(point);
    const pos = t * count;
    const nearest = Math.round(pos);
    const edge = Math.abs(pos - nearest) < 1e-9;
    const i = clamp(edge ? nearest - Number(before) : Math.floor(pos), 0, count - 1);
    const f = clamp(pos - i, 0, 1);
    if (curve === 'pulse') return i % 2;
    if (curve === 'stairs') return i / count;
    if (curve === 'smoothStairs') return (i + smooth(smooth(f))) / count;
    return i % 2 ? 1 - sine(f) : sine(f);
  }
  const bend = point.tension || 0;
  if (bend) {
    const power = 1 + 5 * Math.abs(bend);
    t = bend > 0 ? 1 - (1 - t) ** power : t ** power;
  }
  return curve === 'smooth' ? smooth(t) : curve === 'sine' ? sine(t) : t;
}

/** Evaluate one segment, including a segment trimmed or divided in place.
 * A window stores the span of the original curve and its original levels.
 * This also works for cuts with identical levels but a non-flat interior. */
export function segmentAt(a, b, t, before = false) {
  if (t >= 1 && !before) return b.y;
  if (t <= 0 || a.curve === 'hold') return a.y;
  if (a.window) {
    const [start, end, low, high] = a.window;
    return low + (high - low) * shapeAt(a, start + t * (end - start), before);
  }
  return a.y + (b.y - a.y) * shapeAt(a, t, before);
}

/** Keyframe index at or just before a position. The last stacked value wins. */
export function pointIndex(points, x, before = false) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before ? points[mid].x < x : points[mid].x <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function curveAt(points, x, before = false) {
  if (!points.length) return 0;
  const i = pointIndex(points, x, before);
  if (i < 0) return points[0].y;
  const a = points[i], b = points[i + 1];
  return b ? segmentAt(a, b, (x - a.x) / (b.x - a.x), before) : a.y;
}

/** Boundaries of monotone spans. Tempo indexing, MIDI export and playback
 * must see every turn, even when a wave begins and ends on the same value. */
export function* segmentBreaks(a, b) {
  const n = segments(a);
  if (n === 1 || b.x <= a.x) return;
  const [start, end] = a.window ?? [0, 1];
  for (let i = 1; i < n; i++) {
    const t = (i / n - start) / (end - start);
    if (t > 0 && t < 1) yield a.x + t * (b.x - a.x);
  }
}

/** Insert on the curve without re-bending either side. Returns the existing
 * point when there is a knot at x, so repeated splits never grow the list. */
export function splitCurve(points, x) {
  const i = pointIndex(points, x);
  const a = points[i], b = points[i + 1];
  if (a?.x === x) return i;
  const pt = { x, y: curveAt(points, x) };
  if (a && b) {
    if (a.curve) pt.curve = a.curve;
    if (a.tension) pt.tension = a.tension;
    if (a.cycles) pt.cycles = a.cycles;
    if ((a.curve && a.curve !== 'linear' && a.curve !== 'hold') || a.tension) {
      const [start, end, low, high] = a.window ?? [0, 1, a.y, b.y];
      const mid = start + (end - start) * ((x - a.x) / (b.x - a.x));
      points[i] = { ...a, window: [start, mid, low, high] };
      pt.window = [mid, end, low, high];
    }
  }
  points.splice(i + 1, 0, pt);
  return i + 1;
}

/** Sanitize legacy points before passing them to the audio clock. */
export function cleanShape(pt) {
  if (!CURVES.includes(pt.curve)) delete pt.curve;
  if (bendable(pt.curve) && Number.isFinite(pt.tension)) pt.tension = clamp(pt.tension, -1, 1);
  else delete pt.tension;
  if (isPeriodic(pt.curve) && Number.isInteger(pt.cycles)) pt.cycles = clamp(pt.cycles, 2, 32);
  else delete pt.cycles;
  const w = pt.window;
  if (!Array.isArray(w) || w.length !== 4 || !w.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) || w[0] >= w[1]) delete pt.window;
}
