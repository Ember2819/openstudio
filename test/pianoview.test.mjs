import test from 'node:test';
import assert from 'node:assert/strict';
import { pianoView, zoomPiano, MAX_PIANO_SCALE, MIN_PIANO_SCALE } from '../src/ui/pianoview.js';

test('opening a pattern centers the notes or the selected root key including both pitch extremes', () => {
  const inputs = { width: 810, height: 369, steps: 16, opening: true };
  for (const root of [0, 22, 60, 81, 126, 127]) {
    const p = pianoView({ ...inputs, root, notes: [] });
    const y = (127 - root) * p.row - p.y;
    assert.ok(y >= 0 && y + p.row <= inputs.height);
    assert.ok(p.scale * inputs.steps <= inputs.width);
    const n = { p: root, s: 0, l: 1 };
    assert.deepEqual(pianoView({ ...inputs, notes: [n] }), p);
  }
});

test('large imported patterns start with visible editable notes but can zoom out to fit', () => {
  const input = { width: 950, height: 520, steps: 180000, notes: [{ p: 66, s: 4850, l: 1 }, { p: 41, s: 10000, l: 1 }] };
  const edit = pianoView({ ...input, opening: true });
  assert.ok(edit.scale >= 6 && edit.left > 0 && edit.left < 4850 * edit.scale);
  const full = pianoView(input);
  assert.ok(full.scale * input.steps < input.width && full.left === 0);
  const selection = pianoView({ ...input, selection: true });
  for (const { p, s, l } of input.notes) {
    assert.ok(s * selection.scale > selection.left && (s + l) * selection.scale < selection.left + input.width);
    assert.ok((127 - p) * selection.row > selection.y && (128 - p) * selection.row < selection.y + input.height);
  }
});

test('zoom anchors the note under the cursor in both directions and stays bounded', () => {
  const view = { scale: 12, row: 16, left: 803, y: 900 };
  const changed = zoomPiano(view, 2, 4, 131, 76);
  assert.equal((view.left + 131) / view.scale, (changed.left + 131) / changed.scale);
  assert.equal((view.y + 76) / view.row, (changed.y + 76) / changed.row);
  assert.deepEqual(zoomPiano(changed, 0.5, -4, 131, 76), view);
  assert.equal(zoomPiano(view, 1000, 0, 0, 0).scale, MAX_PIANO_SCALE);
  assert.equal(zoomPiano(view, 0, 0, 0, 0).scale, MIN_PIANO_SCALE);
});
