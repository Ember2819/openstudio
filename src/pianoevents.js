import { clamp } from './util.js';
import { STEP_LANES, graphStroke, stepLimit, stepValue } from './stepproperties.js';

// Event handles share a time coordinate in a chord. Compare both axes to
// choose a voice, preferring a selected voice when two handles coincide.
export function pickEvent(notes, selection, key, point, scale, height) {
  const lane = STEP_LANES[key];
  let nearest = null, best = Infinity;
  for (const note of notes) {
    const dx = Math.abs(note.s - point.step) * scale;
    if (dx > 9) continue;
    const dy = Math.abs(stepValue(note, key) - point.value) * (height - 16) / (lane.max - lane.min);
    // In the space below the handle the stem remains a useful target.
    const distance = dx * dx + Math.min(12, dy) ** 2 + dy * 0.01;
    if (distance < best || (distance === best && selection.has(note))) {
      nearest = note;
      best = distance;
    }
  }
  return nearest;
}

export function eventWriter(key, beforeChange, relative = false) {
  let changed = false;
  return (note, value) => {
    const { min, max } = STEP_LANES[key];
    const next = relative && key !== 'fine' ? clamp(Math.round(value * 1e6) / 1e6, min, max) : stepLimit(key, value);
    if (Math.abs(stepValue(note, key) - next) < 1e-8) return false;
    if (!changed) beforeChange();
    changed = true;
    if (key !== 'v' && !next) delete note[key];
    else note[key] = next;
    return true;
  };
}

/** Always move a group from its original values, even after clipping. */
export function relativeEvents(notes, key, beforeChange) {
  const starts = new Map();
  for (const n of notes) starts.set(n, stepValue(n, key));
  const write = eventWriter(key, beforeChange, true);
  return (delta) => {
    let changed = false;
    for (const [note, value] of starts) if (write(note, value + delta)) changed = true;
    return changed;
  };
}

/** One event per distinct onset in a freehand pass. Avoid editing another
 * voice in the same chord while moving the first handle up and down. */
export function eventBrush(notes, key, beforeChange) {
  const write = eventWriter(key, beforeChange);
  const voices = new Map();
  let last = null;
  return (hit, point) => {
    let changed = false;
    const at = { step: hit?.s ?? point.step, value: point.value };
    if (last && last.step !== at.step) {
      const lo = Math.min(last.step, at.step), hi = Math.max(last.step, at.step);
      const crossed = new Map();
      for (const n of notes) {
        if (n.s <= lo || n.s >= hi) continue;
        const t = (n.s - last.step) / (at.step - last.step);
        const v = last.value + (at.value - last.value) * t;
        const prev = crossed.get(n.s);
        const distance = Math.abs(stepValue(n, key) - v);
        if (!prev || distance < prev.distance) crossed.set(n.s, { n, v, distance });
      }
      for (const { n, v } of crossed.values()) {
        if (!voices.has(n.s)) voices.set(n.s, n);
        if (write(voices.get(n.s), v)) changed = true;
      }
    }
    last = at;
    if (hit) {
      if (!voices.has(hit.s)) voices.set(hit.s, hit);
      if (write(voices.get(hit.s), point.value)) changed = true;
    }
    return { changed, note: hit && voices.get(hit.s) };
  };
}

export function eventRamp(notes, key, beforeChange) {
  const byTime = new Map();
  for (const n of notes) {
    if (!byTime.has(n.s)) byTime.set(n.s, []);
    byTime.get(n.s).push(n);
  }
  const paint = graphStroke(byTime, key, 'ramp', Infinity, beforeChange);
  return (point) => paint(point).length > 0;
}
