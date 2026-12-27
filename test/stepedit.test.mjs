import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { paintSteps } from '../src/stepedit.js';

const note = { s: 3.75, p: 62, l: 0.14, v: 0.23, pan: -0.2, mx: 0.3, fine: 13 };

test('remembered steps restore chords and retain expression and timing', () => {
  const notes = [note, { ...note, s: 3.9999999 }, { ...note, p: 65, sl: true }];
  const muted = paintSteps(notes, 3, 3, false, 60, true);
  assert.deepEqual(muted.map((n) => n.m), [true, undefined, true]);
  assert.equal(muted[1], notes[1]);
  assert.equal(note.m, undefined);
  assert.equal(paintSteps(muted, 3, 3, false, 60, true), null);
  assert.deepEqual(paintSteps(muted, 3, 3), notes);
  assert.deepEqual(paintSteps(muted, 3, 3, false), [notes[1]]);
});

test('painting across populated steps retains existing voices and ignores already active chords', () => {
  const notes = [{ ...note, m: true }, note, { ...note, s: 2, m: true }];
  const painted = paintSteps(notes, 5, 2, true, 0);
  assert.deepEqual(painted, [notes[0], note, { ...note, s: 2 },
    { p: 0, s: 4, l: 1, v: 0.78 }, { p: 0, s: 5, l: 1, v: 0.78 }]);
  assert.equal(paintSteps(painted, 2, 5, true), null);
  assert.equal(paintSteps([note, notes[0]], 3, 3, true), null);
  assert.throws(() => paintSteps([], 0, 1e8, true), RangeError);
  assert.throws(() => paintSteps([], -1, 0, false), RangeError);
  assert.throws(() => paintSteps([], 0, 0.5, false), RangeError);
});

test('a sweep adds a single undo checkpoint and one change event, including backwards drags', () => {
  const s = new Store(), pat = s.currentPattern, id = s.selectedChannel.id;
  let events = 0;
  s.on('notes', () => events++);
  const beforeChange = () => s.checkpoint();
  assert.equal(s.paintSteps(pat, id, 40, 0, false, { beforeChange }), false);
  assert.equal(s.paintSteps(pat, id, 40, 0, true, { beforeChange }), true);
  assert.equal(s.paintSteps(pat, id, 0, 40, true, { beforeChange }), false);
  assert.equal(events, 1);
  assert.equal(s.undoStack.length, 1);
  assert.equal(pat.bars, 3);
  assert.equal(pat.notes[id].length, 41);
  s.undo();
  assert.equal(s.currentPattern.notes[id]?.length ?? 0, 0);
});
