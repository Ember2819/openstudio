// Pure edits used by the editor's drag previews and by MCP. Never change a
// point in place: playback can still be reading the previous set of points.
import { clamp } from './util.js';
import { MAX_STEP, checkStep } from './timeline.js';
import { CURVES, bendable, isPeriodic, pointIndex, splitCurve } from './automationcurve.js';
import { resizeAutomation } from './automation.js';

export const MIN_LENGTH = 1e-6;
const MAX_STROKE = 65536;

export function shapePoint(point, { curve = point.curve || 'linear', cycles, tension }) {
  if (!CURVES.includes(curve)) throw new RangeError('Unknown automation curve.');
  if (tension != null && (!bendable(curve) || !Number.isFinite(tension) || Math.abs(tension) > 1))
    throw new RangeError('Tension needs a linear, smooth or sine segment and a value from −1 to 1.');
  if (cycles != null && (!isPeriodic(curve) || !Number.isInteger(cycles) || cycles < 2 || cycles > 32))
    throw new RangeError('Choose 2–32 divisions for stairs, smooth stairs, pulse or wave.');
  const next = { x: point.x, y: point.y };
  if (curve !== 'linear') next.curve = curve;
  if (bendable(curve) && (tension ?? point.tension)) next.tension = tension ?? point.tension;
  if (isPeriodic(curve) && (cycles ?? point.cycles)) next.cycles = cycles ?? point.cycles;
  return next;
}

function selection(points, indices) {
  const selected = new Set(indices);
  if (!selected.size) throw new RangeError('Select at least one point.');
  for (const i of selected) if (!Number.isInteger(i) || !points[i]) throw new RangeError('Unknown point index ' + i + '. Read the curve again.');
  return selected;
}

function level(y) {
  if (!Number.isFinite(y) || y < 0 || y > 1) throw new RangeError('Enter a value from 0 to 1.');
  return y;
}

function unpin(pt) {
  if (!pt.window) return pt;
  const next = { ...pt };
  delete next.window;
  return next;
}

/** Inserting without a value cuts the current segment exactly. Explicit
 * levels can stack at a step for an instantaneous change. */
export function insertPoint(auto, x, y, shape) {
  checkStep(x);
  if (x > auto.len) throw new RangeError('Point is past the end of this curve.');
  const points = [...auto.points];
  if (y == null) return { points, index: splitCurve(points, x) };
  const index = pointIndex(points, x) + 1;
  if (index) points[index - 1] = unpin(points[index - 1]);
  points.splice(index, 0, shapePoint({ x, y: level(y) }, shape ?? {}));
  return { points, index };
}

export function shapePoints(auto, indices, shape) {
  const points = [...auto.points];
  let changed = false;
  for (const i of selection(points, indices)) {
    if (i === points.length - 1) continue;
    points[i] = shapePoint(points[i], shape);
    changed = true;
  }
  if (!changed) throw new RangeError('The last point has no following segment.');
  return { points };
}

export function removePoints(auto, indices) {
  const removed = selection(auto.points, indices);
  if (auto.points.length - removed.size < 2) throw new RangeError('Keep at least two automation points.');
  const points = [];
  for (let i = 0; i < auto.points.length; i++) {
    if (removed.has(i)) continue;
    const pt = auto.points[i];
    points.push(removed.has(i + 1) ? unpin(pt) : pt);
  }
  return { points };
}

// Windows keep the original shape after a trim. Carry them through a
// uniform translation or inversion, release them when just one end changes.
function levels(points, selected, change, both) {
  return points.map((pt, i) => {
    const left = selected.has(i);
    const right = selected.has(i + 1);
    if (!left && !(right && pt.window)) return pt;
    const y = left ? level(change(pt.y)) : pt.y;
    if (pt.window && left && right && both) {
      const [a, b, lo, hi] = pt.window;
      return { ...pt, y, window: [a, b, change(lo), change(hi)] };
    }
    if (y === pt.y && (!right || change(points[i + 1].y) === points[i + 1].y)) return pt;
    return { ...unpin(pt), y };
  });
}

export function setLevels(auto, indices, y) {
  return { points: levels(auto.points, selection(auto.points, indices), () => level(y), false) };
}

export function invertPoints(auto, indices) {
  return { points: levels(auto.points, selection(auto.points, indices), (y) => 1 - y, true) };
}

/** Apply one translation to the entire selection, respecting neighbouring
 * points. Slide moves *time* for all followers including the clip end, but
 * only changes the levels of the selected points. */
export function movePoints(auto, indices, dx, dy, slide = false) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new RangeError('Invalid point movement.');
  const { points, len } = auto;
  const selected = selection(points, indices);
  let first = points.length;
  let left = slide ? MIN_LENGTH - len : -len, right = slide ? MAX_STEP - len : len;
  let low = -1, high = 1;
  for (const i of selected) {
    first = Math.min(first, i);
    const pt = points[i];
    if (!selected.has(i - 1) && !slide) left = Math.max(left, (points[i - 1]?.x ?? 0) - pt.x);
    if (!selected.has(i + 1) && !slide) right = Math.min(right, (points[i + 1]?.x ?? len) - pt.x);
    low = Math.max(low, -pt.y);
    high = Math.min(high, 1 - pt.y);
    if (pt.window && selected.has(i + 1)) {
      low = Math.max(low, -pt.window[2], -pt.window[3]);
      high = Math.min(high, 1 - pt.window[2], 1 - pt.window[3]);
    }
  }
  if (slide) left = Math.max(left, (points[first - 1]?.x ?? 0) - points[first].x);
  dx = clamp(dx, left, right);
  dy = clamp(dy, low, high);
  // Adding a negative delta back to the last point may land one ulp
  // before its neighbour. Clamp the entire run, including stacked points.
  const before = points[first - 1]?.x ?? 0;
  const nextLen = slide ? clamp(len + dx, Math.max(before, MIN_LENGTH), MAX_STEP) : len;
  const result = dy ? levels(points, selected, (y) => clamp(y + dy, 0, 1), true) : points.slice();
  if (dx) {
    for (let i = first; i < points.length;) {
      if (!slide && !selected.has(i)) { i++; continue; }
      let end = i + 1;
      while (end < points.length && (slide || selected.has(end))) end++;
      const min = points[i - 1]?.x ?? 0;
      const max = points[end]?.x ?? nextLen;
      for (; i < end; i++) result[i] = { ...result[i], x: clamp(points[i].x + dx, min, max) };
    }
  }
  return { points: result, len: nextLen, dx, dy };
}

export function stretchCurve(auto, len) {
  checkStep(len);
  if (len < MIN_LENGTH) throw new RangeError('Enter a positive length in steps.');
  return { len, points: auto.points.map((pt) => ({ ...pt, x: (pt.x / auto.len) * len })) };
}

export function flatCurve(auto, y) {
  return { points: [{ x: 0, y: level(y) }, { x: auto.len, y }] };
}

/** Fill in skipped snap positions in either direction. A stroke replaces
 * only its covered interval, including points stacked at its endpoints. */
export function paintCurve(auto, from, to, grid, hold = false) {
  if (!(grid > 0 && Number.isFinite(grid))) throw new RangeError('Choose a grid size.');
  const [a, b] = from.x <= to.x ? [from, to] : [to, from];
  checkStep(a.x);
  checkStep(b.x);
  level(a.y);
  level(b.y);
  if (b.x > auto.len) throw new RangeError('Stroke is past the end of this curve.');
  const start = Math.floor(a.x / grid + 1e-8) + 1;
  const end = Math.ceil(b.x / grid - 1e-8);
  if (end - start > MAX_STROKE || !Number.isSafeInteger(end)) throw new RangeError('Choose a coarser grid or draw a shorter stroke.');
  const left = pointIndex(auto.points, a.x, true) + 1;
  const right = pointIndex(auto.points, b.x) + 1;
  const points = auto.points.slice(0, left);
  if (left) points[left - 1] = unpin(points[left - 1]);
  const add = (x, y) => points.push(hold ? { x, y, curve: 'hold' } : { x, y });
  if (a.x !== b.x) {
    add(a.x, a.y);
    for (let i = start; i < end; i++) {
      const x = grid * i;
      if (x > a.x && x < b.x) add(x, a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x));
    }
  }
  add(b.x, b.y);
  const index = to.x === a.x ? left : points.length - 1;
  return { points: points.concat(auto.points.slice(right)), index };
}

export function applyCurve(store, auto, { len = auto.len, points }) {
  resizeAutomation(store, auto, len);
  if (points) auto.points = points;
}
