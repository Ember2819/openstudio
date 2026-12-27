// Piano-roll note operations as pure functions over note lists ({ p, s, l, v, pan?, fine?, m? }, times in steps).
// Each returns the notes that should replace the input (the caller swaps them in as one undo step), so they are easy
// to test and to share between the piano roll and agent tools.

import { MAX_PITCH } from './util.js';

export const MAX_EDIT_NOTES = 1000000;
const checkCount = (count) => {
  if (count > MAX_EDIT_NOTES) throw new RangeError('This edit would create over a million notes. Select a shorter range or use a larger grid.');
};
const EPS = 1e-6;
const round = (x) => Math.round(x * 1e6) / 1e6;
const copy = (n, patch) => ({ ...n, ...patch });

// Avoid argument-count limits in large MIDI imports and cache this once per drag.
export function noteBounds(notes) {
  let start = Infinity, end = -Infinity, last = -Infinity;
  let low = Infinity, high = -Infinity, peak = 0;
  for (const n of notes) {
    start = Math.min(start, n.s);
    end = Math.max(end, n.s + n.l);
    last = Math.max(last, n.s);
    low = Math.min(low, n.p);
    high = Math.max(high, n.p);
    peak = Math.max(peak, n.v);
  }
  return { start, end, last, low, high, peak };
}

/** Group notes that start together (within `tol` steps) into chords, in time order. */
export function chords(list, tol = 0.05) {
  const sorted = [...list].sort((a, b) => a.s - b.s || a.p - b.p);
  const out = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n.s - last.s <= tol) last.notes.push(n);
    else out.push({ s: n.s, notes: [n] });
  }
  for (const c of out) c.end = c.notes.reduce((end, n) => Math.max(end, n.s + n.l), c.s);
  return out;
}

/**
 * Arpeggiate chords: each chord becomes a run of its notes, one every `rate` steps until the chord ends.
 * pattern: 'up' | 'down' | 'updown' | 'downup' | 'random'; gate: note length as a fraction of `rate`;
 * octaves: extend the run up by whole octaves (1 = just the chord); seed: for 'random'.
 */
export function arpeggiate(list, { rate = 1, pattern = 'up', gate = 0.9, octaves = 1, seed = 1 } = {}) {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError('Arpeggio rate must be positive');
  let r = seed >>> 0 || 1;
  const rand = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 2 ** 32; };
  const out = [];
  for (const c of chords(list)) {
    const base = [...c.notes].sort((a, b) => a.p - b.p);
    const tones = [];
    for (let o = 0; o < Math.max(1, octaves) && 12 * o <= MAX_PITCH; o++) {
      for (const n of base) {
        const p = n.p + 12 * o;
        if (p <= MAX_PITCH) tones.push({ n, p });
      }
    }
    let seq;
    if (pattern === 'down') seq = [...tones].reverse();
    else if (pattern === 'updown') seq = [...tones, ...tones.slice(1, -1).reverse()];
    else if (pattern === 'downup') seq = [...[...tones].reverse(), ...tones.slice(1, -1)];
    else seq = tones;
    if (!seq.length) continue;
    const steps = Math.max(1, Math.ceil((c.end - c.s - EPS) / rate));
    checkCount(out.length + steps);
    for (let i = 0; i < steps; i++) {
      const t = pattern === 'random' ? tones[Math.floor(rand() * tones.length)] : seq[i % seq.length];
      const s = c.s + i * rate;
      const l = Math.min(c.end - s, Math.max(0.0625, rate * gate));
      out.push(copy(t.n, { p: t.p, s: round(s), l: round(l) || l }));
    }
  }
  return out;
}

/**
 * Strum chords: spread each chord's notes over `spread` steps, upwards (low note first) or downwards. Notes keep their
 * end times; velocity can taper by `taper` (0..1) from the first note of the strum to the last.
 */
export function strum(list, { spread = 0.5, direction = 'up', taper = 0 } = {}) {
  const out = [];
  for (const c of chords(list)) {
    const notes = [...c.notes].sort((a, b) => (direction === 'down' ? b.p - a.p : a.p - b.p));
    const k = notes.length;
    notes.forEach((n, i) => {
      const off = k > 1 ? (spread * i) / (k - 1) : 0;
      const delay = Math.min(off, Math.max(0, n.l - 0.0625));
      const s = round(n.s + delay);
      const l = n.l - delay;
      out.push(copy(n, { s, l: round(l) || l, v: Math.max(MIN_VEL, n.v * (1 - taper * (k > 1 ? i / (k - 1) : 0))) }));
    });
  }
  return out;
}

/** Chop every note into pieces of `size` steps (the last piece takes what is left). */
export function chop(list, size = 1) {
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Chop size must be positive');
  const out = [];
  for (const n of list) {
    if (n.l <= size + EPS) {
      checkCount(out.length + 1);
      out.push(copy(n));
      continue;
    }
    const count = Math.ceil((n.l - EPS) / size);
    checkCount(out.length + count);
    for (let i = 0; i < count; i++) {
      const l = i + 1 === count ? n.l - i * size : size;
      out.push(copy(n, { s: round(n.s + i * size), l: round(l) || l }));
    }
  }
  return out;
}

/** Add a quieter grace note `offset` steps before every note (a flam). */
export function flam(list, { offset = 0.25, velocity = 0.6 } = {}) {
  if (!Number.isFinite(offset) || offset <= 0) throw new RangeError('Flam offset must be positive');
  const out = [];
  for (const n of list) {
    checkCount(out.length + (n.s - offset >= -EPS ? 2 : 1));
    out.push(copy(n));
    if (n.s - offset >= -EPS) out.push(copy(n, { s: round(Math.max(0, n.s - offset)), l: Math.min(offset, n.l), v: Math.max(MIN_VEL, n.v * velocity) }));
  }
  return out;
}

// Use the same tie-break (downwards) at the keyboard, in the editor and
// for MCP transforms. Never move a boundary key outside the MIDI range.
export function nearestScalePitch(pitch, root, intervals) {
  const matches = (p) => intervals.includes((((p - root) % 12) + 12) % 12);
  if (matches(pitch)) return pitch;
  for (let d = 1; d < 12; d++) {
    if (pitch >= d && matches(pitch - d)) return pitch - d;
    if (pitch + d <= MAX_PITCH && matches(pitch + d)) return pitch + d;
  }
  return pitch;
}

export function snapToScale(list, root, intervals) {
  const pitches = new Map();
  return list.map((n) => {
    if (!pitches.has(n.p)) pitches.set(n.p, nearestScalePitch(n.p, root, intervals));
    return copy(n, { p: pitches.get(n.p) });
  });
}

/** Velocity ramp from `from` to `to` (0..1) across the notes in time order (fade in / out). */
export function velocityRamp(list, from, to) {
  if (!list.length) return [];
  const { start: lo, last: hi } = noteBounds(list);
  return list.map((n) => copy(n, { v: Math.max(MIN_VEL, Math.min(1, from + (to - from) * (hi > lo ? (n.s - lo) / (hi - lo) : 1))) }));
}

/** Set each note's length to `ratio` of the distance to the next note start (staccato < 1, legato = 1). */
export function articulate(list, ratio = 0.5) {
  const starts = [...new Set(list.map((n) => n.s))].sort((a, b) => a - b);
  const after = new Map();
  let j = 0;
  for (const start of starts) {
    while (j < starts.length && starts[j] <= start + EPS) j++;
    after.set(start, starts[j]);
  }
  return list.map((n) => {
    const next = after.get(n.s);
    return next == null ? copy(n, { l: round(Math.max(0.0625, n.l * ratio)) }) : copy(n, { l: round(Math.max(0.0625, (next - n.s) * ratio)) });
  });
}

/** Keep notes inside a pitch range by moving them by octaves (FL's "Limit"). */
export function limitRange(list, lo, hi) {
  return list.map((n) => {
    let p = n.p;
    while (p < lo && p + 12 <= 127) p += 12;
    while (p > hi && p - 12 >= 0) p -= 12;
    return copy(n, { p });
  });
}

/** Lowest velocity a note may have (0 would be silent, and NaN would even break JSON saves). */
export const MIN_VEL = 1 / 127;

/** Clamp a velocity into MIN_VEL..1; anything non-finite (missing, NaN…) falls back to `fallback`. */
export function clampVelocity(v, fallback = 0.78) {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(MIN_VEL, Math.min(1, v));
}

/** Clamp every velocity into MIN_VEL..1, repairing notes imported from files that carry 0 / invalid velocities. */
export function normalizeVelocities(list, fallback = 0.78) {
  return list.map((n) => {
    const v = clampVelocity(n.v, fallback);
    return v === n.v ? copy(n) : copy(n, { v });
  });
}

// Find the closest beat of a two-cell swing grid. A delayed offbeat can
// make the next even beat closer than an ordinary rounding rule suggests.
function nearestGrid(value, size, swing) {
  if (!swing) return Math.round(value / size) * size;
  const pair = 2 * Math.floor(value / (2 * size));
  const local = value / size - pair;
  const odd = 1 + swing;
  return (pair + (local < odd / 2 ? 0 : local < 1 + odd / 2 ? odd : 2)) * size;
}

/** In place, move toward the grid by a fraction, preserving note lengths on request. */
export function quantizeNotes(list, size, { startsOnly = false, strength = 1, swing = 0 } = {}) {
  if (!Number.isFinite(size) || size <= 0 || !(strength >= 0 && strength <= 1) || !(swing >= 0 && swing < 1)) {
    throw new RangeError('Choose a positive grid size, 0–100% strength and less than 100% swing.');
  }
  if (!strength) return;
  const toward = (v, target) => strength === 1 ? target : v + (target - v) * strength;
  for (const n of list) {
    n.s = Math.max(0, toward(n.s, nearestGrid(n.s, size, swing)));
    if (!startsOnly) n.l = toward(n.l, Math.max(size, nearestGrid(n.l, size, 0)));
  }
}

/** Move starts within their own bar. Keep chord timing and gates intact,
 * including notes crossing a bar line. */
export function rotateNotes(list, amount, barSteps) {
  if (!Number.isFinite(amount) || !Number.isFinite(barSteps) || barSteps <= 0) throw new RangeError('Invalid rotation or bar length');
  const delta = amount % barSteps;
  if (!delta) return;
  for (const n of list) {
    const base = Math.floor(n.s / barSteps) * barSteps;
    let offset = (n.s - base) + delta;
    if (offset < -EPS) offset += barSteps;
    if (offset >= barSteps - EPS) offset -= barSteps;
    n.s = base + Math.max(0, offset);
  }
}

/** Shorten long gates to the current division, leaving ornaments intact. */
export function discardLengths(list, size) {
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Choose a positive grid size.');
  for (const n of list) n.l = Math.min(n.l, size);
}

// The random stream is supplied by the caller so a preview, undo and an
// MCP dry run can all use the exact same sequence of offsets.
export function humanizeNotes(list, random, { timing = 0.06, velocity = 0.1, pan = 0 } = {}) {
  const offset = (amount) => (random() * 2 - 1) * amount;
  for (const n of list) {
    n.s = Math.max(0, n.s + offset(timing));
    n.v = Math.min(1, Math.max(0, n.v + offset(velocity)));
    if (pan) n.pan = Math.min(1, Math.max(-1, (n.pan ?? 0) + offset(pan)));
  }
}

/** In place, extend each note to the next distinct start. Chord tones share the same end. */
export function quickLegato(list) {
  const sorted = [...list].sort((a, b) => a.s - b.s);
  let next = 0;
  for (const n of sorted) {
    while (next < sorted.length && sorted[next].s <= n.s + 1e-6) next++;
    if (next < sorted.length) n.l = sorted[next].s - n.s;
  }
}

/** Mirror note starts horizontally around the span the notes cover, keeping their ends (FL's "Flip horizontally"). */
export function flipHorizontal(list) {
  if (!list.length) return [];
  const { start: lo, end: hi } = noteBounds(list);
  return list.map((n) => copy(n, { s: round(lo + hi - (n.s + n.l)) }));
}

/** Mirror pitches vertically around the middle of the pitch range the notes span (FL's "Flip vertically"). */
export function flipVertical(list) {
  if (!list.length) return [];
  const { low: lo, high: hi } = noteBounds(list);
  return list.map((n) => {
    const patch = { p: lo + hi - n.p };
    if (n.fine) patch.fine = -n.fine; // fine pitch is vertical too, so it mirrors with the note
    return copy(n, patch);
  });
}

/**
 * Glue same-pitch notes that overlap or touch (FL's Ctrl+G): each chain of notes on one pitch whose start falls
 * at or before the chain's current end (+`gap` tolerance steps) becomes a single note from the first start to the
 * last end. The merged note keeps the earliest note's properties and the loudest velocity.
 */
export function glue(list, { gap = 0 } = {}) {
  const chains = new Map();
  const out = [];
  for (const n of [...list].sort((a, b) => a.s - b.s)) {
    // A slide controls another note and a mute must stay silent. Keep those streams separate.
    const key = n.p * 4 + (n.sl ? 2 : 0) + (n.m ? 1 : 0);
    const prev = chains.get(key);
    if (prev && n.s <= prev.s + prev.l + gap + EPS) {
      prev.l = Math.max(prev.l, n.s + n.l - prev.s);
      prev.v = Math.max(clampVelocity(prev.v), clampVelocity(n.v));
    } else {
      const note = copy(n);
      chains.set(key, note);
      out.push(note);
    }
  }
  // An already separated selection should not gain an undo step just because it was unsorted.
  return out.length === list.length ? list.map((n) => copy(n)) : out;
}
