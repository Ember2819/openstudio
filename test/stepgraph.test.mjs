import test from 'node:test';
import assert from 'node:assert/strict';
import { paintGraph, graphStroke, columnValue, stepBuckets } from '../src/stepproperties.js';

test('graph paints chords and interpolates in either direction without adding hits', () => {
  const a = { v: 0.4 }, b = { v: 0.3 }, c = { v: 0.6 };
  const notes = new Map([[0, [a, b]], [2, [c]]]);
  let calls = 0;
  const before = () => calls++;
  paintGraph(notes, 'v', { step: 4, value: 1 }, { step: 0, value: 0 }, before);
  assert.deepEqual([a.v, b.v, c.v], [1 / 127, 1 / 127, 0.5]);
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


test('pitch graph transposes a chord from its lowest voice without merging high keys', () => {
  const chord = [{ p: 68, s: 3 }, { p: 61, s: 3 }, { p: 65, s: 3 }];
  const buckets = stepBuckets(chord);
  assert.equal(columnValue(chord, 'p'), 61);
  for (const [value, pitches] of [[0, [7, 0, 4]], [127, [127, 120, 124]], [53, [60, 53, 57]]]) {
    const point = { step: 3, value };
    assert.equal(paintGraph(buckets, 'p', point, point, () => {}), true);
    assert.deepEqual(chord.map((n) => n.p), pitches);
  }
});

test('shift preserves roll spacing, fractional note lengths and the pattern boundary', () => {
  const list = [{ s: 15.25, l: 0.125 }, { s: 15, l: 1 }, { s: 914, l: 3 }];
  const buckets = stepBuckets(list, 0, 16);
  assert.equal(buckets.size, 1);
  const point = { step: 15, value: 0.95 };
  paintGraph(buckets, 'shift', point, point, () => {}, 16);
  assert.deepEqual(list.map((n) => n.s), [15.99, 15.74, 914]);
  assert.ok(list.slice(0, 2).every((n) => n.l > 0 && n.s + n.l <= 16));
  point.value = 0;
  paintGraph(buckets, 'shift', point, point, () => {}, 16);
  assert.deepEqual(list.map((n) => n.s), [15.25, 15, 914]);
  assert.equal(list[1].l, 1);
  assert.equal(list[2].l, 3);
});


test('a right-drag ramp restores the original sparse values when reversed', () => {
  const notes = [0, 2, 4, 6, 8].map((s) => ({ s }));
  let calls = 0;
  const paint = graphStroke(stepBuckets(notes), 'pan', 'ramp', 16, () => calls++);
  paint({ step: 4, value: 0.5 });
  paint({ step: 8, value: 1 });
  assert.deepEqual(notes.map((n) => n.pan), [undefined, undefined, 0.5, 0.75, 1]);
  paint({ step: 0, value: -1 });
  assert.deepEqual(notes.map((n) => n.pan), [-1, -0.25, 0.5, undefined, undefined]);
  assert.equal(calls, 1);
});

test('scaling uses the original values even after clipping', () => {
  const notes = [0.25, 0.6, 0.8].map((v, s) => ({ v, s }));
  const paint = graphStroke(stepBuckets(notes), 'v', 'scale', 16, () => {});
  paint({ step: 0, value: 0.5 });
  assert.deepEqual(notes.map((n) => n.v), [0.5, 1, 1]);
  paint({ step: 1, value: 0.125 });
  assert.deepEqual(notes.map((n) => n.v), [0.13, 0.3, 0.4]);
});

test('returning to the original shift also returns the unclipped release time', () => {
  const notes = [{ s: 15.25, l: 0.125 }, { s: 15, l: 1 }];
  const paint = graphStroke(stepBuckets(notes), 'shift', 'draw', 16, () => {});
  paint({ step: 15, value: 0.99 });
  paint({ step: 15, value: 0 });
  assert.deepEqual(notes, [{ s: 15.25, l: 0.125 }, { s: 15, l: 1 }]);
});
