import { curveAt, pointIndex, segmentAt, segmentBreaks, segments } from '../automationcurve.js';

/** Add the visible part of a source to a canvas path. Trace both sides of
 * every jump, even when the discontinuity falls between device pixels.
 * Budget detail by screen width when zoomed out over dense recordings. */
export function curvePath(ctx, points, from, to, left, right, top, bottom) {
  if (!points.length || right <= left || to <= from) return false;
  const scale = (right - left) / (to - from);
  const x = (s) => left + (s - from) * scale;
  const y = (v) => bottom - v * (bottom - top);
  ctx.moveTo(left, y(curveAt(points, from)));
  let pos = from;
  const first = pointIndex(points, from);
  const last = pointIndex(points, to);
  const columns = Math.ceil(right - left);
  if (last - first > 3 * columns) {
    for (let i = 1; i < columns; i++) ctx.lineTo(left + i, y(curveAt(points, from + i / scale)));
  } else {
    for (let i = first; i <= last; i++) {
      const a = points[i], b = points[i + 1];
      if (!b) break;
      const end = Math.min(to, b.x);
      if (a && end > pos) {
        const span = b.x - a.x;
        const plot = (s, before) => ctx.lineTo(x(s), y(segmentAt(a, b, (s - a.x) / span, before)));
        const bend = !!a.tension || (a.curve && a.curve !== 'linear' && a.curve !== 'hold' && a.curve !== 'stairs' && a.curve !== 'pulse');
        const trace = (stop) => {
          if (bend) {
            const steps = Math.ceil((stop - pos) * scale / 2);
            for (let n = 1; n < steps; n++) plot(pos + (stop - pos) * n / steps);
          }
          plot(stop, true);
          pos = stop;
        };
        if (segments(a) <= 8 + 2 * span * scale) {
          for (const stop of segmentBreaks(a, b)) {
            if (stop >= end) break;
            if (stop > pos) { trace(stop); plot(stop); }
          }
          trace(end);
        } else {
          // An entire pulse train may occupy less than one screen pixel.
          for (let px = 1; px < (end - pos) * scale; px++) plot(pos + px / scale);
          plot(end, true);
        }
      }
      if (b.x <= to) ctx.lineTo(x(b.x), y(b.y));
      pos = end;
    }
  }
  ctx.lineTo(right, y(curveAt(points, to)));
  return true;
}
