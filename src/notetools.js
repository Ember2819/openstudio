// Piano-roll note operations as pure functions over note lists ({ p, s, l, v, pan?, fine?, m? }, times in steps).
// Each returns the notes that should replace the input (the caller swaps them in as one undo step), so they are easy
// to test and to share between the piano roll and agent tools.

export const MAX_EDIT_NOTES = 1000000;
const checkCount = (count) => {
  if (count > MAX_EDIT_NOTES) throw new RangeError('This edit would create over a million notes. Select a shorter range or use a larger grid.');
};
const EPS = 1e-6;
const round = (x) => Math.round(x * 10000) / 10000;
const copy = (n, patch) => ({ ...n, ...patch });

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
    for (let o = 0; o < Math.max(1, octaves); o++) for (const n of base) tones.push({ n, p: n.p + 12 * o });
    let seq;
    if (pattern === 'down') seq = [...tones].reverse();
    else if (pattern === 'updown') seq = [...tones, ...tones.slice(1, -1).reverse()];
    else if (pattern === 'downup') seq = [...[...tones].reverse(), ...tones.slice(1, -1)];
    else seq = tones;
    if (!seq.length) continue;
    const steps = Math.max(1, Math.round((c.end - c.s) / rate - EPS) || 1);
    checkCount(out.length + steps);
    for (let i = 0; i < steps; i++) {
      const t = pattern === 'random' ? tones[Math.floor(rand() * tones.length)] : seq[i % seq.length];
      const s = c.s + i * rate;
      out.push(copy(t.n, { p: Math.min(127, t.p), s: round(s), l: round(Math.max(0.0625, Math.min(rate * gate, c.end - s))) }));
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
      const end = n.s + n.l;
      const s = n.s + off;
      out.push(copy(n, { s: round(s), l: round(Math.max(0.0625, end - s)), v: Math.max(0.02, n.v * (1 - taper * (k > 1 ? i / (k - 1) : 0))) }));
    });
  }
  return out;
}

/** Chop every note into pieces of `size` steps (the last piece takes what is left). */
export function chop(list, size = 1) {
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Chop size must be positive');
  const out = [];
  for (const n of list) {
    if (n.l <= size + EPS) { out.push(copy(n)); continue; }
    const count = Math.ceil((n.l - EPS) / size);
    checkCount(out.length + count);
    for (let i = 0; i < count; i++) {
      out.push(copy(n, { s: round(n.s + i * size), l: round(Math.min(size, n.l - i * size)) }));
    }
  }
  return out;
}

/** Add a quieter grace note `offset` steps before every note (a flam). */
export function flam(list, { offset = 0.25, velocity = 0.6 } = {}) {
  const out = [];
  for (const n of list) {
    out.push(copy(n));
    if (n.s - offset >= -EPS) out.push(copy(n, { s: round(Math.max(0, n.s - offset)), l: round(Math.min(offset, n.l)), v: Math.max(0.02, n.v * velocity) }));
  }
  return out;
}

/** Move every pitch to the nearest note of a scale (`intervals` above `root`, 0 = C); ties go down. */
export function snapToScale(list, root, intervals) {
  const inScale = (p) => intervals.includes((((p - root) % 12) + 12) % 12);
  return list.map((n) => {
    if (inScale(n.p)) return copy(n);
    for (let d = 1; d < 12; d++) {
      if (inScale(n.p - d)) return copy(n, { p: n.p - d });
      if (inScale(n.p + d)) return copy(n, { p: n.p + d });
    }
    return copy(n);
  });
}

/** Velocity ramp from `from` to `to` (0..1) across the notes in time order (fade in / out). */
export function velocityRamp(list, from, to) {
  if (!list.length) return [];
  const lo = Math.min(...list.map((n) => n.s));
  const hi = Math.max(...list.map((n) => n.s));
  return list.map((n) => copy(n, { v: Math.max(0.02, Math.min(1, from + (to - from) * (hi > lo ? (n.s - lo) / (hi - lo) : 1))) }));
}

/** Set each note's length to `ratio` of the distance to the next note start (staccato < 1, legato = 1). */
export function articulate(list, ratio = 0.5) {
  const starts = [...new Set(list.map((n) => n.s))].sort((a, b) => a - b);
  return list.map((n) => {
    const next = starts.find((s) => s > n.s + EPS);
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
export const MIN_VEL = 0.02;

/** Clamp a velocity into MIN_VEL..1; anything non-finite (0, missing, NaN…) falls back to `fallback`. */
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
  const lo = Math.min(...list.map((n) => n.s));
  const hi = Math.max(...list.map((n) => n.s + n.l));
  return list.map((n) => copy(n, { s: round(lo + hi - (n.s + n.l)) }));
}

/** Mirror pitches vertically around the middle of the pitch range the notes span (FL's "Flip vertically"). */
export function flipVertical(list) {
  if (!list.length) return [];
  const lo = Math.min(...list.map((n) => n.p));
  const hi = Math.max(...list.map((n) => n.p));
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
