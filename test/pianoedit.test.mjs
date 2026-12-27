import test from 'node:test';
import assert from 'node:assert/strict';
import { resizeNote, cutNotes, sweptNotes, paintPath, paintedNotes, noteFields, updateNote } from '../src/pianoedit.js';
import { MAX_STEP } from '../src/timeline.js';

test('resizing imported notes never quantizes the original length or creates negative time', () => {
  const hit = { s: 0.345, l: 0.01 };
  assert.deepEqual(resizeNote(hit, 0), hit);
  assert.deepEqual(resizeNote(hit, -1, false, 1), hit);
  assert.deepEqual(resizeNote(hit, 0.5), { s: hit.s, l: 0.51 });
  const left = resizeNote(hit, -1, true);
  assert.equal(left.s, 0);
  assert.equal(left.s + left.l, hit.s + hit.l);
  assert.deepEqual(resizeNote({ s: MAX_STEP - 1, l: 1 }, 8), { s: MAX_STEP - 1, l: 1 });
});

test('fast erases cross every short hit in both directions but skip unrelated pitches', () => {
  const row = Array.from({ length: 64 }, (_, i) => ({ p: 62, s: i / 4, l: 0.125 }));
  const notes = [...row, { p: 63, s: 3, l: 5 }, { p: 62, s: 16.1, l: 1 }];
  const a = { step: 0, row: 65.4 }, b = { step: 16, row: 65.4 };
  assert.deepEqual(sweptNotes(notes, a, b), row);
  assert.deepEqual(sweptNotes(notes, b, a), row);
});

test('a diagonal cut across a chord keeps expression and untouched boundaries', () => {
  const notes = [62, 61, 60, 59].map((p) => ({ p, s: 0.25, l: 4, v: 0.73, mx: 0.4, sl: true }));
  let checkpoints = 0;
  const tails = cutNotes(notes, { pitch: 60, step: 4.25 }, { pitch: 62, step: 1.25 }, () => checkpoints++);
  assert.equal(checkpoints, 1);
  assert.deepEqual(tails.map((n) => n.s), [1.25, 2.75]);
  assert.deepEqual(notes.map((n) => n.l), [1, 2.5, 4, 4]);
  for (const tail of tails) assert.equal(tail.s + tail.l, 4.25);
  assert.deepEqual(tails[0], { ...notes[0], s: 1.25, l: 3 });
});

test('painting triplets backwards retains existing notes, adds chords once and bounds extreme drags', () => {
  const a = { step: 0, pitch: 60 }, b = { step: 4, pitch: 60 };
  const cells = paintPath(b, a, 1 / 3);
  assert.equal(cells.length, 13);
  const existing = [{ s: 0.333333, l: 0.123, p: 60, v: 0.42 }];
  const hit = paintedNotes(existing, cells, (p) => [p, p + 7], 1 / 3, true);
  assert.equal(hit.additions.length, 25);
  assert.equal(hit.removed.size, 0);
  assert.ok(hit.additions.every((n) => n.sl));
  assert.equal(paintedNotes([...hit.additions, ...existing], cells, (p) => [p, p + 7], 1 / 3, true).additions.length, 0);
  assert.throws(() => paintPath(a, { ...a, step: 1e9 }, 1 / 3), RangeError);
});

test('monophonic painting replaces the visited onsets only', () => {
  const a = { step: 2, pitch: 60 }, b = { step: 3, pitch: 68 };
  const cells = paintPath(a, b, 1, true);
  assert.deepEqual(cells, [a, b]);
  const notes = [{ s: 2, p: 60 }, { s: 2, p: 64 }, { s: 3, p: 67 }, { s: 4, p: 62 }];
  const made = paintedNotes(notes, cells, (p) => [p, p + 4], 1, false, true);
  assert.deepEqual([...made.removed], [notes[1], notes[2]]);
  assert.deepEqual(made.additions, [{ s: 3, p: 68, l: 1, v: 0.78 }]);
});

test('note fields display one-based bar and step without rounding untouched MIDI values', () => {
  const note = { p: 127, v: 1 / 127, s: 12 + 1 / 24, l: 1 / 24, fine: 17.23, mx: 0, m: false };
  const fields = noteFields(note, 12);
  assert.equal(fields.bar, 2);
  assert.equal(fields.step, 1.041667);
  assert.equal(fields.v, 0.787);
  assert.deepEqual(updateNote(note, 12, fields), note);
  assert.deepEqual(updateNote(note, 12, { pan: -19.5, sl: true }), { ...note, pan: -0.195, sl: true });
  assert.deepEqual(updateNote(note, 12, { bar: 3 }), { ...note, s: note.s + 12 });
  assert.equal(note.sl, undefined);
  assert.deepEqual(noteFields({ p: 60, s: 0, l: 1, v: 1 }, 6), {
    p: 60, bar: 1, step: 1, length: 1, fine: 0, m: false, sl: false, v: 100, pan: 0, mx: 0, my: 0,
  });
});

test('editing one note preserves unknown attributes, clears defaults and refuses invalid time and expression', () => {
  const note = { p: 60, v: 1, s: 0, l: 1, fine: 11, pan: 0.25, sl: true, m: true, tag: 42 };
  assert.deepEqual(updateNote(note, 6, { p: 0, v: 35, bar: 3, step: 6.5, length: 0.125, pan: 0, fine: 0, sl: false, m: false, mx: -100 }),
    { p: 0, s: 17.5, l: 0.125, v: 0.35, mx: -1, tag: 42 });
  for (const values of [{ bar: 2.25 }, { step: 7 }, { bar: 0 }, { step: 0 }, { p: -1 }, { p: 128 },
    { length: 0 }, { v: 101 }, { fine: -121 }, { mx: NaN }, { my: Infinity }, { pan: -101 }, { length: MAX_STEP }]) {
    assert.throws(() => updateNote(note, 6, values), RangeError);
  }
  assert.equal(note.m, true);
});
