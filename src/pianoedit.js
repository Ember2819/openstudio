import { clamp, MAX_PITCH } from './util.js';
import { MAX_EDIT_NOTES } from './notetools.js';
import { MAX_STEP, checkStep } from './timeline.js';
import { sweepTest } from './sweep.js';

const EPS = 1e-6;
const rounded = (value) => Math.round(value * 1e6) / 1e6;
export const MIN_NOTE_LENGTH = 1 / 16;

/** Resize by a snapped displacement, preserving any original microtiming.
 * Never stretch a short MIDI hit just because the grid is coarser than it. */
export function resizeNote(original, delta, left = false, minimum = MIN_NOTE_LENGTH) {
  const { s, l } = original;
  if (Math.abs(delta) < EPS) return { s, l };
  const min = Math.min(l, minimum);
  if (left) {
    const start = clamp(s + delta, 0, s + l - min);
    return { s: start, l: l - (start - s) };
  }
  return { s, l: clamp(l + delta, min, MAX_STEP - s) };
}

export function sweptNotes(notes, from, to) {
  const crossed = sweepTest(from, to);
  return notes.filter((n) => crossed(MAX_PITCH - n.p, n.s, n.l));
}

/** Find the split point at each pitch. Work off the original list only so a
 * new tail cannot be split twice, and keep expression and slide metadata. */
export function cutNotes(notes, from, to, beforeChange) {
  const low = Math.min(from.pitch, to.pitch), high = Math.max(from.pitch, to.pitch);
  const tails = [], sources = [];
  for (const n of notes) {
    if (n.p < low || n.p > high) continue;
    const t = low === high ? 0 : (n.p - from.pitch) / (to.pitch - from.pitch);
    const at = from.step + (to.step - from.step) * t;
    if (at <= n.s + EPS || at >= n.s + n.l - EPS) continue;
    if (notes.length + tails.length >= MAX_EDIT_NOTES) throw new RangeError('This cut would create over a million notes. Choose a shorter cut.');
    tails.push({ ...n, s: at, l: n.s + n.l - at });
    sources.push(n);
  }
  if (tails.length) {
    beforeChange();
    for (let i = 0; i < tails.length; i++) sources[i].l = tails[i].s - sources[i].s;
  }
  return tails;
}

/** Visit all grid cells crossed by a paint stroke. Monophonic painting
 * visits at most one pitch per step even during a nearly vertical sweep. */
export function paintPath(from, to, size, mono = false) {
  const x0 = Math.max(0, Math.floor(from.step / size + EPS));
  const x1 = Math.max(0, Math.floor(to.step / size + EPS));
  const dx = x1 - x0, dy = to.pitch - from.pitch;
  const count = Math.max(Math.abs(dx), mono ? 0 : Math.abs(dy));
  if (!(size > 0) || !Number.isFinite(count) || count >= 65536) throw new RangeError('Zoom in or paint a shorter range of notes.');
  const cells = [];
  for (let i = 0; i <= count; i++) {
    const t = count ? i / count : 1;
    const step = Math.round(x0 + dx * t) * size;
    if (step < MAX_STEP) cells.push({ step, pitch: Math.round(from.pitch + dy * t) });
  }
  return cells;
}

/** Add only missing pitches. Existing onsets keep their individual note
 * data unless deliberately replaced in monophonic mode. */
export function paintedNotes(notes, cells, intervals, length, slide, mono = false) {
  const onsets = new Map(), additions = [], removed = new Set();
  for (const cell of cells) {
    const key = rounded(cell.step);
    if (!onsets.has(key)) onsets.set(key, new Map());
  }
  for (const n of notes) {
    const chord = onsets.get(rounded(n.s));
    if (!chord) continue;
    if (mono) removed.add(n);
    chord.set(n.p, n);
  }
  for (const cell of cells) {
    const chord = onsets.get(rounded(cell.step));
    for (const interval of mono ? [0] : intervals) {
      const pitch = cell.pitch + interval;
      if (pitch < 0 || pitch > MAX_PITCH) continue;
      const current = chord.get(pitch);
      if (current) { removed.delete(current); continue; }
      const n = { p: pitch, s: cell.step, l: Math.min(length, MAX_STEP - cell.step), v: 0.78 };
      if (slide) n.sl = true;
      chord.set(pitch, n);
      additions.push(n);
    }
  }
  return { additions, removed };
}

/** Check the full bar that the editor will create before committing a note. */
export function checkNoteTime({ s, l }, barSteps) {
  checkStep(s);
  if (!(Number.isFinite(l) && l > 0 && s + l > s)) throw new RangeError('Choose a positive note length.');
  const end = checkStep(s + l);
  checkStep(Math.ceil(end / barSteps - EPS) * barSteps);
}

// A musician sees bar 1, step 1 at the pattern origin. Preserve untouched
// fields exactly, including MIDI ticks that cannot be shown as short decimals.
const percent = ['v', 'pan', 'mx', 'my'];
export function noteFields(note, barSteps) {
  const bar = Math.floor(note.s / barSteps);
  const step = note.s - bar * barSteps + 1;
  const fields = {
    p: note.p, bar: bar + 1, step: rounded(step) < barSteps + 1 ? rounded(step) : step, length: rounded(note.l) || note.l,
    fine: rounded(note.fine ?? 0), m: !!note.m, sl: !!note.sl,
  };
  for (const key of percent) fields[key] = Math.round((note[key] ?? (key === 'v' ? 0.78 : 0)) * 100000) / 1000;
  return fields;
}

/** Make a draft. A dialog opening, previewing or closing without changes
 * must never edit the note or change its representation on disk. */
export function updateNote(note, barSteps, values) {
  const original = noteFields(note, barSteps);
  const v = { ...original, ...values };
  const next = { ...note };
  if (!Number.isInteger(v.p) || v.p < 0 || v.p > MAX_PITCH) throw new RangeError('Choose a pitch from C0 to G10.');
  if (!Number.isSafeInteger(v.bar) || v.bar < 1) throw new RangeError('Choose a whole bar from 1 onward.');
  if (v.bar !== original.bar) next.s += (v.bar - original.bar) * barSteps;
  if (v.step !== original.step) {
    if (!(Number.isFinite(v.step) && v.step >= 1 && v.step < barSteps + 1)) throw new RangeError(`Step must be at least 1 and below ${barSteps + 1}.`);
    next.s = (v.bar - 1) * barSteps + (v.step - 1);
  }
  next.p = v.p;
  if (v.length !== original.length) next.l = v.length;
  checkNoteTime(next, barSteps);
  for (const key of [...percent, 'fine']) {
    if (v[key] === original[key]) continue;
    const limit = key === 'fine' ? 120 : 100;
    const min = key === 'v' ? 0 : -limit;
    if (!Number.isFinite(v[key]) || v[key] < min || v[key] > limit) throw new RangeError(`Use a value from ${min} to ${limit}.`);
    if (key !== 'v' && !v[key]) delete next[key];
    else next[key] = key === 'fine' ? v[key] : v[key] / 100;
  }
  for (const key of ['m', 'sl']) {
    if (v[key] === original[key]) continue;
    if (v[key]) next[key] = true;
    else delete next[key];
  }
  return next;
}
