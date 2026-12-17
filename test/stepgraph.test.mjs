import test from 'node:test';
import assert from 'node:assert/strict';
import { paintGraph } from '../src/ui/stepgraph.js';

test('graph paints chords and interpolates in either direction without adding hits', () => {
  const a = { v: 0.4 }, b = { v: 0.3 }, c = { v: 0.6 };
  const notes = new Map([[0, [a, b]], [2, [c]]]);
  let calls = 0;
  const before = () => calls++;
  paintGraph(notes, 'v', { step: 4, value: 1 }, { step: 0, value: 0 }, before);
  assert.deepEqual([a.v, b.v, c.v], [0.02, 0.02, 0.5]);
  assert.equal(calls, 1);
  assert.equal(notes.size, 2);
  paintGraph(notes, 'pan', { step: 0, value: -1 }, { step: 2, value: 1 }, before);
  assert.deepEqual([a.pan, b.pan, c.pan], [-1, -1, 1]);
});

test('reset removes optional values and unchanged steps take no checkpoint', () => {
  const note = { fine: 22 };
  const notes = new Map([[3, [note]]]);
  let calls = 0;
  const point = { step: 3, value: 0 };
  for (let i = 0; i < 2; i++) paintGraph(notes, 'fine', point, point, () => calls++);
  assert.equal(calls, 1);
  assert.deepEqual(note, {});
});
