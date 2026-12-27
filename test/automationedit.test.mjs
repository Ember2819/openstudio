import test from 'node:test';
import assert from 'node:assert/strict';
import { CURVES, curveAt } from '../src/automationcurve.js';
import { applyCurve, shapePoint, shapePoints, setLevels, insertPoint, invertPoints, movePoints, removePoints, stretchCurve, paintCurve } from '../src/automationedit.js';
import { MAX_STEP } from '../src/timeline.js';
import { Store } from '../src/state.js';

const curve = () => ({ len: 16, points: [{ x: 0, y: 0.2 }, { x: 4, y: 0.5 }, { x: 8, y: 0.25 }, { x: 12, y: 0.75 }, { x: 16, y: 0.9 }] });
const xs = (draft) => draft.points.map((pt) => pt.x);
const ys = (draft) => draft.points.map((pt) => pt.y);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + ' differs from ' + b);

test('sculpt segments without changing the original points or retaining incompatible parameters', () => {
  const a = curve();
  const b = shapePoints(a, [0, 1, 4], { curve: 'sine', tension: 0.6 });
  assert.deepEqual(b.points[1], { x: 4, y: 0.5, curve: 'sine', tension: 0.6 });
  assert.deepEqual(shapePoints(b, [1], { curve: 'smoothStairs', cycles: 7 }).points[1],
    { x: 4, y: 0.5, curve: 'smoothStairs', cycles: 7 });
  assert.deepEqual(shapePoints(b, [1], { curve: 'linear', tension: 0 }).points[1], a.points[1]);
  assert.throws(() => shapePoints(a, [4], { curve: 'hold' }), /last point/);
  assert.throws(() => shapePoints(a, [0, -1], { tension: 0.2 }), /index/);
  assert.throws(() => shapePoint(a.points[0], { curve: 'hold', tension: 0.25 }), /Tension/);
  assert.throws(() => shapePoint(a.points[0], { curve: 'stairs', cycles: 2.5 }), /divisions/);
  assert.throws(() => shapePoint(a.points[0], { curve: 'linear', cycles: 8 }), /divisions/);
  assert.deepEqual(a, curve());
});

test('insert, invert, move and stretch preserve hidden extrema inside trimmed windows', () => {
  for (const kind of CURVES) {
    const a = curve();
    a.points[1] = shapePoint(a.points[1], { curve: kind });
    const { points, index } = insertPoint(a, 5);
    assert.equal(index, 2);
    const b = { ...a, points };
    const second = { ...b, ...insertPoint(b, 7.2) };
    const all = second.points.map((_, i) => i);
    const inv = invertPoints(second, all);
    const shift = movePoints(second, all, 0, 0.05);
    const stretch = stretchCurve(second, 9);
    for (let i = 0; i <= 256; i++) {
      const x = i / 16, y = curveAt(a.points, x);
      close(curveAt(second.points, x), y);
      close(curveAt(inv.points, x), 1 - y);
      close(curveAt(shift.points, x), y + 0.05);
      close(curveAt(stretch.points, x * 9 / 16), y);
    }
  }
});

test('partial changes release only adjacent curve windows and preserve stacked step order', () => {
  let a = curve();
  Object.assign(a.points[1], { curve: 'wave', cycles: 5 });
  for (const x of [5, 6, 7]) a = { ...a, ...insertPoint(a, x) };
  assert.equal(insertPoint(a, 6).points.length, a.points.length);
  const changed = setLevels(a, [3], 0.93);
  for (const i of [2, 3]) assert.equal(changed.points[i].window, undefined);
  for (const i of [1, 4]) assert.deepEqual(changed.points[i], a.points[i]);
  close(curveAt(changed.points, 6), 0.93);
  const stack = insertPoint(a, 6, 0.99, { curve: 'hold' });
  assert.equal(stack.index, 4);
  assert.equal(curveAt(stack.points, 6), 0.99);
  assert.equal(curveAt(stack.points, 6, true), curveAt(a.points, 6, true));
  assert.equal(removePoints(a, [3]).points[2].window, undefined);
  assert.throws(() => removePoints(a, [1, 2, 3, 4, 5, 6, 7]), /two/);
});

test('point selections clamp as a group and slide does not move the followers vertically', () => {
  const a = curve();
  const b = movePoints(a, [1, 2], 9, -0.5);
  assert.deepEqual(xs(b), [0, 8, 12, 12, 16]);
  assert.deepEqual(ys(b), [0.2, 0.25, 0, 0.75, 0.9]);
  const c = movePoints(a, [1, 3], 3, 0.5, true);
  assert.deepEqual(xs(c), [0, 7, 11, 15, 19]);
  assert.deepEqual(ys(c), [0.2, 0.75, 0.25, 1, 0.9]);
  assert.equal(c.len, 19);
  const d = movePoints(a, [2], -99, 0, true);
  assert.deepEqual(xs(d), [0, 4, 4, 8, 12]);
  assert.equal(d.len, 12);
  assert.deepEqual(a, curve());
});

test('collapsing a slide onto an earlier fractional point never reverses a stack', () => {
  const a = { len: 0.7, points: [{ x: 0.1, y: 0.25 }, { x: 0.7, y: 0.5 }, { x: 0.7, y: 0.9 }] };
  const b = movePoints(a, [1], -1, 0, true);
  assert.deepEqual(xs(b), [0.1, 0.1, 0.1]);
  assert.equal(b.len, 0.1);
  assert.equal(curveAt(b.points, 0.1), 0.9);
});

test('snap stroke covers skipped positions, replaces stacks and finishes on the release level', () => {
  const a = { ...curve(), ...insertPoint(curve(), 4, 0.6) };
  const low = { x: 2, y: 0.1 }, high = { x: 6, y: 0.9 };
  const fwd = paintCurve(a, low, high, 1 / 3, true);
  const rev = paintCurve(a, high, low, 1 / 3, true);
  assert.deepEqual(fwd.points, rev.points);
  assert.deepEqual([rev.index, fwd.index, fwd.points.length], [1, 13, 17]);
  assert.deepEqual(fwd.points[7], { x: 4, y: 0.5, curve: 'hold' });
  const same = paintCurve(a, { x: 4, y: 0.1 }, { x: 4, y: 0.9 }, 1);
  assert.deepEqual(same.points[1], { x: 4, y: 0.9 });
  assert.equal(same.points.length, 5);
  const song = { ...a, len: MAX_STEP };
  assert.throws(() => paintCurve(song, low, { x: MAX_STEP, y: 0 }, 1), /shorter/);
});

test('slide follows whole instances, preflights timeline overflow and undoes in one step', () => {
  const store = new Store();
  const auto = store.addAutomation({ name: 'Pan', target: { kind: 'mixer', track: 1, param: 'pan' }, value: 0.25 });
  const clip = { type: 'auto', autoId: auto.id, track: 1, start: 2, len: 16 };
  store.addClip(clip);
  store.addClip({ ...clip, start: 32, offset: 2 });
  const before = store.snapshot();
  store.transaction(() => applyCurve(store, auto, movePoints(auto, [1], 8, 0, true)));
  assert.deepEqual(store.project.playlist.clips.map((c) => c.len), [24, 16]);
  assert.equal(auto.len, 24);
  store.undo();
  assert.equal(store.snapshot(), before);
  const live = store.automation(auto.id);
  assert.throws(() => applyCurve(store, live, stretchCurve(live, MAX_STEP)), /outside the timeline/);
  assert.equal(store.snapshot(), before);
});
