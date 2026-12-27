import { clamp, MAX_PITCH, ROOT_NOTE } from './util.js';
import { MIN_VEL } from './notetools.js';
import { noteStep } from './stepedit.js';

export const STEP_LANES = {
  v: { name: 'Velocity', min: MIN_VEL, max: 1, def: 0.78 },
  pan: { name: 'Pan', min: -1, max: 1, def: 0 },
  p: { name: 'Pitch', min: 0, max: MAX_PITCH, def: ROOT_NOTE },
  shift: { name: 'Shift', min: 0, max: 0.99, def: 0 },
  fine: { name: 'Fine pitch', min: -120, max: 120, def: 0 },
  mx: { name: 'Mod X', min: -1, max: 1, def: 0 },
  my: { name: 'Mod Y', min: -1, max: 1, def: 0 },
};

export function stepBuckets(notes, first = 0, end = Infinity) {
  const buckets = new Map();
  for (const n of notes) {
    const i = noteStep(n);
    if (i < first || i >= end) continue;
    if (!buckets.has(i)) buckets.set(i, []);
    buckets.get(i).push(n);
  }
  return buckets;
}

export function stepValue(n, key) {
  if (key === 'shift') return Math.max(0, n.s - noteStep(n));
  return n[key] ?? STEP_LANES[key].def;
}

// Use the lowest voice and the earliest onset as anchors. These are
// independent of insertion order and survive round trips through MIDI.
export function columnValue(notes, key) {
  if (key !== 'p' && key !== 'shift') return stepValue(notes[0], key);
  let lo = Infinity;
  for (const n of notes) lo = Math.min(lo, stepValue(n, key));
  return lo;
}

const roundTime = (x) => Math.round(x * 1e6) / 1e6;
export function stepLimit(key, value) {
  const { min, max } = STEP_LANES[key];
  if (value <= min) return min;
  const scale = key === 'fine' || key === 'p' ? 1 : 100;
  return clamp(Math.round(value * scale) / scale, min, max);
}

/** Transpose chords and shift rolls as a unit. Clip the gate at the pattern
 * boundary so delaying its last hit doesn't add an entire bar of silence. */
export function setColumn(notes, key, value, beforeChange, { end = Infinity, source = notes, adjust } = {}) {
  const target = stepLimit(key, value);
  let delta;
  if (key === 'p' || key === 'shift') {
    const lo = columnValue(source, key);
    let hi = lo;
    for (const n of source) hi = Math.max(hi, stepValue(n, key));
    delta = Math.min(target - lo, Math.max(0, STEP_LANES[key].max - hi));
  }
  let changed = false;
  function touch() {
    if (!changed) beforeChange();
    changed = true;
  }
  for (let j = 0; j < notes.length; j++) {
    const note = notes[j], base = source[j];
    if (key === 'shift') {
      const start = delta === 0 ? base.s : roundTime(base.s + delta);
      const remaining = end - start;
      const length = start === base.s ? base.l : base.s + base.l >= end - 1e-6 ? remaining : Math.min(base.l, remaining);
      if (Math.abs(start - note.s) < 1e-6 && Math.abs(length - note.l) < 1e-6) continue;
      touch();
      note.s = start;
      note.l = length;
    } else {
      const next = key === 'p' ? base.p + delta : adjust ? stepLimit(key, adjust(stepValue(base, key))) : target;
      if (stepValue(note, key) === next) continue;
      touch();
      if (key !== 'p' && key !== 'v' && next === 0) delete note[key];
      else note[key] = next;
    }
  }
  return changed;
}

/** Interpolate in either direction over sparse hits, without filling rests. */
export function paintGraph(buckets, key, from, to, beforeChange, end = Infinity) {
  let changed = false;
  for (const [i, notes] of buckets) {
    if (i < Math.min(from.step, to.step) || i > Math.max(from.step, to.step)) continue;
    const t = from.step === to.step ? 1 : (i - from.step) / (to.step - from.step);
    const value = from.value + t * (to.value - from.value);
    if (setColumn(notes, key, value, () => { if (!changed) beforeChange(); }, { end })) changed = true;
  }
  return changed;
}


// A ramp pivots around the initial click. Reapply each pointer sample from
// the original values, so reversing the drag restores untouched columns and
// scaling down from a clipped peak recovers the original velocity dynamics.
export function graphStroke(buckets, key, mode, end, beforeChange) {
  const original = new Map();
  let first, last, edited = false, reference;
  const checkpoint = () => {
    if (!edited) beforeChange();
    edited = true;
  };
  return (point) => {
    if (!first) {
      first = point;
      const at = buckets.get(point.step);
      reference = at?.length ? columnValue(at, key) : point.value;
    }
    const from = mode === 'ramp' ? first : last || point;
    const changed = [];
    for (const [i, notes] of buckets) {
      const inside = i >= Math.min(from.step, point.step) && i <= Math.max(from.step, point.step);
      if (mode !== 'scale' && !inside) {
        if (mode !== 'ramp' || !original.has(i)) continue;
        const saved = original.get(i);
        const keys = key === 'shift' ? ['s', 'l'] : [key];
        for (let j = 0; j < notes.length; j++) for (const prop of keys) {
          if (saved[j][prop] == null) delete notes[j][prop];
          else notes[j][prop] = saved[j][prop];
        }
        original.delete(i);
        changed.push(i);
        continue;
      }
      if (!original.has(i)) original.set(i, notes.map((n) => ({ ...n })));
      const source = original.get(i);
      const t = from.step === point.step ? 1 : (i - from.step) / (point.step - from.step);
      let value = from.value + t * (point.value - from.value);
      let adjust;
      if (mode === 'scale') {
        adjust = key === 'v' && reference > 0 ? (v) => v * point.value / reference : (v) => v + point.value - reference;
        value = adjust(columnValue(source, key));
      }
      if (setColumn(notes, key, value, checkpoint, { end, source, adjust })) changed.push(i);
    }
    last = point;
    return changed;
  };
}
