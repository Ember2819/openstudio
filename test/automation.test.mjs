import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { curveAt, normToValue, valueToNorm, targetValid } from '../src/automation.js';

const pts = [{ x: 0, y: 0 }, { x: 8, y: 1 }, { x: 16, y: 0.5, curve: 'hold' }, { x: 24, y: 0 }];

test('curveAt interpolates linearly and clamps outside the points', () => {
  assert.equal(curveAt(pts, -4), 0);
  assert.equal(curveAt(pts, 4), 0.5);
  assert.equal(curveAt(pts, 8), 1);
  assert.equal(curveAt(pts, 100), 0);
});

test('hold segments keep the previous value, smooth segments ease', () => {
  assert.equal(curveAt(pts, 20), 0.5);
  const smooth = [{ x: 0, y: 0, curve: 'smooth' }, { x: 10, y: 1 }];
  assert.ok(curveAt(smooth, 2.5) < 0.25);
  assert.equal(curveAt(smooth, 5), 0.5);
});

test('normalised values map to real parameter ranges', () => {
  const s = new Store();
  const pan = { kind: 'mixer', track: 1, param: 'pan' };
  assert.equal(normToValue(s, pan, 0), -1);
  assert.equal(normToValue(s, pan, 1), 1);
  assert.equal(valueToNorm(s, pan, 0), 0.5);
  const vol = { kind: 'channel', id: s.project.channels[0].id, param: 'vol' };
  assert.ok(targetValid(s, vol));
  assert.equal(targetValid(s, { kind: 'channel', id: 9999, param: 'vol' }), false);
});

test('logarithmic parameters round-trip', () => {
  const s = new Store();
  const ch = s.addChannel({ type: 'sf', name: 'Piano', bank: 0, program: 0 });
  const t = { kind: 'chparam', id: ch.id, key: 'cutoff' };
  const v = normToValue(s, t, 0.5);
  assert.ok(v > 200 && v < 20000);
  assert.ok(Math.abs(valueToNorm(s, t, v) - 0.5) < 1e-9);
});

test('a hold jumps exactly on its keyframe without ramping up to the jump', () => {
  const points = [{ x: 0, y: 0.2, curve: 'hold' }, { x: 2, y: 0.8 }, { x: 2, y: 0.9 }, { x: 3, y: 1 }];
  assert.equal(curveAt(points, 1.99), 0.2);
  assert.equal(curveAt(points, 2, true), 0.2);
  assert.equal(curveAt(points, 2), 0.9);
  assert.equal(curveAt(points, 2.5), 0.95);
});

test('negative values clamp to the low end of logarithmic automation instead of generating NaN', () => {
  const s = new Store();
  const t = { kind: 'chparam', id: s.selectedChannel.id, key: 'cutoff' };
  assert.equal(valueToNorm(s, t, -200), 0);
  assert.equal(valueToNorm(s, t, 0), 0);
  assert.equal(valueToNorm(s, t, 1e6), 1);
});

test('trimming an automation curve keeps the interpolated end and leaves sliced clips alone', async () => {
  const { makeApp, call } = await import('./agent-fixture.mjs');
  const app = makeApp();
  const target = { kind: 'channel', id: 1, param: 'vol' };
  const a = await call(app, 'create_automation', { target, points: [{ step: 0, value: 0 }, { step: 16, value: 1 }] });
  const sliced = app.store.addClip({ type: 'auto', autoId: a.id, track: 2, start: 16, len: 16, offset: 4 });
  const shorter = await call(app, 'update_automation', { id: a.id, length: 8 });
  assert.deepEqual(shorter.points.map((p) => [p.step, p.value]), [[0, 0], [8, 0.5]]);
  assert.equal(shorter.clips[0].length, 8);
  assert.equal(sliced.len, 16);
  const longer = await call(app, 'update_automation', { id: a.id, length: 24 });
  assert.deepEqual(longer.points.map((p) => [p.step, p.value]), [[0, 0], [8, 0.5], [24, 0.5]]);
});

test('a lone automation point, including one on the end boundary, describes a flat curve', async () => {
  const { makeApp, call } = await import('./agent-fixture.mjs');
  const app = makeApp();
  const target = { kind: 'mixer', track: 1, param: 'pan' };
  const a = await call(app, 'create_automation', { target, points: [{ step: 16, value: 0.2 }] });
  assert.deepEqual(a.points.map((p) => [p.step, p.value]), [[0, 0.2], [16, 0.2]]);
  const trim = await call(app, 'update_automation', { id: a.id, length: 1 });
  assert.deepEqual(trim.points.map((p) => [p.step, p.value]), [[0, 0.2], [1, 0.2]]);
});
