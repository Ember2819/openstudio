import test from 'node:test';
import assert from 'node:assert/strict';
import { chords, quantizeNotes, rotateNotes, discardLengths, arpeggiate, strum, chop, flam, snapToScale, velocityRamp, articulate, limitRange, glue, flipHorizontal, flipVertical, clampVelocity, normalizeVelocities, MIN_VEL } from '../src/notetools.js';

const n = (p, s, l, v = 0.8, extra = {}) => ({ p, s, l, v, ...extra });
const triad = [n(64, 0, 8), n(60, 0, 8), n(67, 0, 8)];

test('chords groups notes that start together', () => {
  const c = chords([...triad, n(62, 8, 4)]);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0].notes.map((x) => x.p), [60, 64, 67]);
  assert.equal(c[0].end, 8);
});

test('arpeggiate walks the chord at the given rate and keeps note properties', () => {
  const up = arpeggiate([...triad.slice(0, 2), n(67, 0, 8, 0.8, { pan: -0.5 })], { rate: 2, gate: 0.5 });
  assert.deepEqual(up.map((x) => [x.p, x.s, x.l]), [[60, 0, 1], [64, 2, 1], [67, 4, 1], [60, 6, 1]]);
  assert.equal(up[2].pan, -0.5);
  assert.deepEqual(arpeggiate(triad, { rate: 2, pattern: 'down' }).map((x) => x.p), [67, 64, 60, 67]);
  assert.deepEqual(arpeggiate(triad, { rate: 1, pattern: 'updown' }).map((x) => x.p).slice(0, 6), [60, 64, 67, 64, 60, 64]);
  assert.deepEqual(arpeggiate(triad, { rate: 1, octaves: 2 }).map((x) => x.p).slice(0, 6), [60, 64, 67, 72, 76, 79]);
  const r1 = arpeggiate(triad, { rate: 1, pattern: 'random', seed: 7 }).map((x) => x.p);
  assert.deepEqual(r1, arpeggiate(triad, { rate: 1, pattern: 'random', seed: 7 }).map((x) => x.p), 'deterministic per seed');
  assert.ok(r1.every((p) => [60, 64, 67].includes(p)));
});

test('strum spreads the chord and keeps the end', () => {
  const s = strum(triad, { spread: 1, direction: 'up' });
  assert.deepEqual(s.map((x) => [x.p, x.s, x.s + x.l]), [[60, 0, 8], [64, 0.5, 8], [67, 1, 8]]);
  assert.deepEqual(strum(triad, { spread: 1, direction: 'down' }).map((x) => x.p), [67, 64, 60]);
  const t = strum(triad, { spread: 1, taper: 0.5 });
  assert.ok(t[2].v < t[0].v);
});

test('chop, flam, snapToScale, ramp, articulate, limit', () => {
  assert.deepEqual(chop([n(60, 0, 3.5)], 1).map((x) => [x.s, x.l]), [[0, 1], [1, 1], [2, 1], [3, 0.5]]);
  const f = flam([n(60, 4, 2)], { offset: 0.25 });
  assert.deepEqual(f.map((x) => x.s).sort(), [3.75, 4]);
  const major = [0, 2, 4, 5, 7, 9, 11];
  assert.deepEqual(snapToScale([n(61, 0, 1), n(66, 0, 1), n(60, 0, 1)], 0, major).map((x) => x.p), [60, 65, 60]);
  const ramp = velocityRamp([n(60, 0, 1), n(60, 2, 1), n(60, 4, 1)], 0.2, 1);
  assert.deepEqual(ramp.map((x) => Math.round(x.v * 10) / 10), [0.2, 0.6, 1]);
  assert.deepEqual(articulate([n(60, 0, 4), n(62, 4, 4)], 0.5).map((x) => x.l), [2, 2]);
  assert.deepEqual(limitRange([n(30, 0, 1), n(100, 0, 1), n(60, 0, 1)], 48, 72).map((x) => x.p), [54, 64, 60]);
});

test('glue merges overlapping and touching same-pitch notes into one note per chain', () => {
  // a run of three touching notes on one pitch becomes one note from the first start to the last end
  const run = [n(60, 0, 1, 0.5), n(60, 1, 1, 0.9), n(60, 2, 1, 0.7), n(64, 2, 2)];
  const g = glue(run);
  assert.deepEqual(g.map((x) => [x.p, x.s, x.l]), [[60, 0, 3], [64, 2, 2]]);
  // the merged note keeps the earliest note's properties and the loudest velocity
  assert.equal(g[0].v, 0.9);
  // overlapping notes merge too, and the chain keeps growing through the widest note
  const over = glue([n(60, 0, 2), n(60, 1, 3), n(60, 6, 1)]);
  assert.deepEqual(over.map((x) => [x.s, x.l]), [[0, 4], [6, 1]]);
  // different pitches never merge, unisons on the same start collapse into one
  assert.deepEqual(glue([n(60, 0, 1), n(72, 0, 1), n(60, 0, 1)]).length, 2);
  // a real gap breaks the chain unless `gap` covers it
  assert.deepEqual(glue([n(60, 0, 1), n(60, 3, 1)]).map((x) => x.s), [0, 3]);
  assert.deepEqual(glue([n(60, 0, 1), n(60, 3, 1)], { gap: 2 }).map((x) => [x.s, x.l]), [[0, 4]]);
  // input order does not matter and output stays in time order
  assert.deepEqual(glue([n(60, 2, 1), n(60, 0, 1), n(60, 1, 1)]).map((x) => x.s), [0]);
  // tiny floating-point touching (1.0000001 vs 1) still merges
  assert.equal(glue([n(60, 0, 1.0000001), n(60, 1, 1)]).length, 1);
});

test('flipHorizontal mirrors starts around the covered span and keeps the ends', () => {
  // two notes: [0..2) and [3..4) -> mirrored to [2..4) and [0..1)
  const f = flipHorizontal([n(60, 0, 2), n(62, 3, 1)]);
  assert.deepEqual(f.map((x) => [x.p, x.s, x.s + x.l]), [[60, 2, 4], [62, 0, 1]]);
  assert.deepEqual(flipHorizontal([n(60, 0, 2)]).map((x) => x.s), [0], 'a single note stays put');
  assert.deepEqual(flipHorizontal([]), []);
  // other properties survive
  assert.equal(flipHorizontal([n(60, 0, 2, 0.8, { pan: -0.4 })])[0].pan, -0.4);
});

test('flipVertical mirrors pitches around the span midpoint and mirrors fine pitch', () => {
  // notes at 60 and 72 (span 60..72, midpoint 66) mirror into each other; 64 becomes 68
  const f = flipVertical([n(60, 0, 1), n(72, 1, 1), n(64, 2, 1)]);
  assert.deepEqual(f.map((x) => [x.p, x.s]), [[72, 0], [60, 1], [68, 2]]);
  // rhythm, lengths and velocities are untouched
  const g = flipVertical([n(60, 0, 2, 0.3), n(67, 1, 1, 0.9)]);
  assert.deepEqual(g.map((x) => x.l), [2, 1]);
  assert.deepEqual(g.map((x) => x.v), [0.3, 0.9]);
  assert.deepEqual(flipVertical([n(60, 0, 1)]).map((x) => x.p), [60], 'a single pitch stays put');
  assert.deepEqual(flipVertical([]), []);
  // fine pitch is vertical too: +30 cents mirrors with the note
  const fine = flipVertical([n(61, 0, 1, 0.8, { fine: 30 })])[0];
  assert.deepEqual([fine.p, fine.fine], [61, -30]);
});

test('clampVelocity and normalizeVelocities repair zero and invalid velocities', () => {
  assert.equal(clampVelocity(0), MIN_VEL, 'zero velocity becomes audible');
  assert.equal(clampVelocity(-0.5), MIN_VEL);
  assert.equal(clampVelocity(2), 1);
  assert.equal(clampVelocity(NaN), 0.78, 'NaN would break JSON.stringify saves, so it falls back');
  assert.equal(clampVelocity(undefined), 0.78);
  assert.equal(clampVelocity(0.5), 0.5);
  const fixed = normalizeVelocities([n(60, 0, 1, 0), n(62, 1, 1, 1.4), n(64, 2, 1, NaN), n(66, 3, 1, 0.5)]);
  assert.deepEqual(fixed.map((x) => x.v), [MIN_VEL, 1, 0.78, 0.5]);
  assert.deepEqual(fixed.map((x) => x.p), [60, 62, 64, 66], 'only the velocity changes');
  // already-valid notes come back untouched (same velocity value)
  const ok = normalizeVelocities([n(60, 0, 1, 0.7)]);
  assert.equal(ok[0].v, 0.7);
});

test('glue preserves muted and slide notes and leaves unrelated precise timing intact', () => {
  const notes = [n(60, 0, 1), n(60, 1, 1, 0.5, { m: true }), n(60, 2, 1, 0.5, { sl: true }), n(64, 1 / 3, 1 / 3)];
  assert.deepEqual(glue(notes), notes);
  const glued = glue([...notes, n(60, 0.5, 1)]);
  assert.equal(glued.length, 4);
  assert.equal(glued.find((note) => note.p === 64).s, 1 / 3);
  assert.ok(glued.some((note) => note.sl) && glued.some((note) => note.m));
  assert.equal(notes[0].l, 1);
});

test('scale snapping and octave extensions respect the limits of the MIDI keyboard', () => {
  const snapped = snapToScale([n(0, 0, 1), n(127, 0, 1)], 0, [1, 8, 11]);
  assert.deepEqual(snapped.map((x) => x.p), [1, 121]);
  const tones = arpeggiate([n(116, 0, 4)], { octaves: 3 });
  assert.ok(tones.every((x) => x.p === 116));
});

test('editing sub-step and dotted notes never creates a zero duration or overshoots a short note', () => {
  const short = [n(60, 0, 0.01), n(65, 0, 0.02)];
  for (const list of [arpeggiate(short), strum(short, { spread: 3 })]) {
    assert.ok(list.length);
    for (const note of list) assert.ok(note.l > 0 && note.s + note.l <= 0.020001);
  }
  const split = chop([n(62, 0, 1.00003)]);
  assert.ok(split.every((x) => x.l > 0));
  assert.ok(Math.abs(split.reduce((s, x) => s + x.l, 0) - 1.00003) < 1e-6);
  const arp = arpeggiate([n(62, 0, 1.25)]);
  assert.equal(arp.length, 2);
  assert.equal(arp[1].l, 0.25);
  assert.throws(() => flam(short, { offset: -0.1 }), /positive/);
});

test('partial quantization keeps fractional gates and finds the closest swung subdivision', () => {
  const list = [n(60, 0.25, 0.125), n(64, 0.68, 2.25), n(69, 1.28, 0.1), n(72, 3.85, 0.25)];
  const original = structuredClone(list);
  quantizeNotes(list, 1, { strength: 0 });
  assert.deepEqual(list, original);
  quantizeNotes(list, 1, { startsOnly: true, strength: 0.5 });
  assert.deepEqual(list.map((note) => note.l), [0.125, 2.25, 0.1, 0.25]);
  assert.ok(Math.abs(list[1].s - 0.84) < 1e-8);
  quantizeNotes(original, 1, { swing: 0.5 });
  assert.deepEqual(original.map((note) => [note.s, note.l]), [[0, 1], [0, 2], [1.5, 1], [4, 1]]);
  assert.throws(() => quantizeNotes(list, 0));
  assert.throws(() => quantizeNotes(list, 0.5, { swing: 1 }));
});

test('bar rotation wraps in both directions in 6/8 and retains expressive details and short notes', () => {
  const notes = [n(60, 0.15, 1, 0.2, { fine: 17 }), n(67, 0.15, 0.125), n(62, 12, 2, 1, { sl: true }), n(64, 23.5, 0.25)];
  const original = structuredClone(notes);
  rotateNotes(notes, -0.5, 12);
  assert.deepEqual(notes.map((x) => x.s), [11.65, 11.65, 23.5, 23]);
  rotateNotes(notes, 12.5, 12);
  assert.deepEqual(notes.map((x) => ({ ...x, s: Math.round(x.s * 100) / 100 })), original);
  discardLengths(notes, 1 / 3);
  assert.deepEqual(notes.map((x) => x.l), [1 / 3, 0.125, 1 / 3, 0.25]);
});
