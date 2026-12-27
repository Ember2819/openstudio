import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { TempoMap } from '../src/tempo.js';
import { resizeAutomation } from '../src/automation.js';
import { bendable, CURVES, isPeriodic, segmentBreaks, curveAt, splitCurve } from '../src/automationcurve.js';
import { MAX_STEP } from '../src/timeline.js';
import { timeGrid } from '../src/ui/snap.js';

const close = (a, b, message = '') => assert.ok(Math.abs(a - b) < 1e-8, message + ' ' + a + ' ≈ ' + b);

function shape(curve, length = 64, tension = -0.37, cycles = 5) {
  const point = { x: 0, y: 0.92, curve };
  if (bendable(curve)) point.tension = tension;
  if (isPeriodic(curve)) point.cycles = cycles;
  return [point, { x: length, y: 0.04 }];
}

test('tension is continuous through a straight line and bends smooth and sine shapes both ways', () => {
  for (const curve of ['linear', 'smooth', 'sine']) {
    const values = [-1, -0.5, 0, 0.5, 1].map((bend) => curveAt(shape(curve, 8, bend), 4));
    close(values[2], 0.48);
    for (let i = 1; i < values.length; i++) assert.ok(values[i - 1] > values[i]);
  }
});

test('stairs and pulses change at exact fractional edges, including the left limit at a point', () => {
  const stairs = [{ x: 0, y: 0, curve: 'stairs', cycles: 4 }, { x: 2, y: 1 }];
  assert.deepEqual([...segmentBreaks(...stairs)], [0.5, 1, 1.5]);
  assert.equal(curveAt(stairs, 0.5), 0.25);
  assert.equal(curveAt(stairs, 0.5, true), 0);
  assert.equal(curveAt(stairs, 2, true), 0.75);
  assert.equal(curveAt(stairs, 2), 1);
  const pulse = shape('pulse', 1.5, 0, 2);
  for (const [x, y] of [[0, 0.92], [0.5, 0.04], [1, 0.92], [1.5, 0.04]]) close(curveAt(pulse, x), y);
  close(curveAt(pulse, 1, true), 0.04);
});

test('inserting several points on any curve leaves both sides and exact jumps intact', () => {
  for (const curve of CURVES) {
    const original = shape(curve, 64), copy = structuredClone(original);
    const cuts = [32, 22.25, 52.75, 44.1, 9.25, 63, ...segmentBreaks(...original)];
    for (const step of cuts) {
      const i = splitCurve(copy, step);
      assert.equal(copy[i].x, step);
      const length = copy.length;
      assert.equal(splitCurve(copy, step), i);
      assert.equal(copy.length, length);
    }
    for (const x of [...cuts, ...Array.from({ length: 1025 }, (_, i) => i / 16)]) {
      for (const before of [true, false]) close(curveAt(copy, x, before), curveAt(original, x, before), curve + ' at ' + x);
    }
  }
});

test('shortening an automation preserves the earlier motion and extension holds only the last value, even after load', () => {
  for (const curve of CURVES) {
    const s = new Store(), target = { kind: 'tempo' };
    const a = s.addAutomation({ target, name: 'Trim', len: 64, value: 0.3 });
    const points = a.points = shape(curve, 64);
    const whole = s.addClip({ type: 'auto', autoId: a.id, start: 3, track: 0, len: 64 });
    const part = s.addClip({ type: 'auto', autoId: a.id, start: 70, track: 0, len: 64, offset: 2 });
    resizeAutomation(s, a, 52.55);
    resizeAutomation(s, a, 40.25);
    assert.equal(whole.len, 40.25);
    assert.equal(part.len, 64);
    resizeAutomation(s, a, 68);
    const loaded = new Store();
    loaded.load(s.serialize());
    const next = loaded.automation(a.id);
    for (let x = 0; x <= 68; x += 0.125) close(curveAt(next.points, x), curveAt(points, Math.min(40.25, x)), curve);
  }
});

test('a clipped periodic tempo map preserves intermediate changes, time and inverse time', () => {
  for (const curve of ['wave', 'pulse', 'stairs', 'smoothStairs']) {
    for (const cycles of [2, 3, 9, 32]) {
      const s = new Store(), target = { kind: 'tempo' };
      const a = s.addAutomation({ target, name: 'Tempo', len: 177, value: 0.3 });
      a.points = shape(curve, 177, 0, cycles);
      const clip = s.addClip({ type: 'auto', autoId: a.id, start: 1.25, len: 161.125, offset: 2.5, track: 1 });
      resizeAutomation(s, a, 128);
      const map = new TempoMap(s, 'song');
      let time = 0;
      for (let i = 0; i <= 200; i++) {
        const duration = map.stepDur(i);
        close(map.timeAt(i + 0.625), time + duration * 0.625, curve + ' step ' + i);
        close(map.stepAt(time + duration * 0.625), i + 0.625, curve);
        time += duration;
      }
      assert.equal(clip.len, 161.125);
    }
  }
});

test('extending past the last Playlist step is rejected before changing either instance', () => {
  const s = new Store();
  const a = s.addAutomation({ target: { kind: 'tempo' }, name: 'End', len: 16, value: 0.5 });
  for (const start of [0, MAX_STEP - 16]) s.addClip({ type: 'auto', autoId: a.id, track: 1, start, len: 16 });
  const before = s.snapshot();
  for (const end of [20, -12, Infinity, 0]) {
    assert.throws(() => resizeAutomation(s, a, end));
    assert.equal(s.snapshot(), before);
  }
});

test('automatic grid generation stays proportional to the viewport even on an enormous automation', () => {
  for (const length of [2, 32, 65536, MAX_STEP]) {
    const { lines } = timeGrid(0, 640, 640 / length, 4, 16, 1);
    assert.ok(lines.length <= 110);
    assert.ok(lines.filter((p) => p.label).length <= 18);
  }
});

test('all turns of a huge periodic tempo share the index budget, while an ordinary ramp stays exact', () => {
  const s = new Store();
  for (const [start, len] of [[0, 64], [128, MAX_STEP - 128]]) {
    const a = s.addAutomation({ name: 'Map', target: { kind: 'tempo' }, len, value: 0.5 });
    a.points = shape(start ? 'wave' : 'linear', len, 0, 32);
    s.addClip({ type: 'auto', autoId: a.id, start, len, track: 0 });
  }
  const map = new TempoMap(s, 'song');
  const total = map.timeAt(MAX_STEP);
  assert.ok(Number.isFinite(total));
  assert.ok(Math.abs(map.stepAt(total) - MAX_STEP) < 1e-5);
  const indexed = map.runs.filter((r) => r.sums);
  assert.equal(indexed[0].stride, 1);
  assert.ok(indexed.length >= 64);
  assert.ok(indexed.reduce((n, r) => n + r.sums.length - 1, 0) <= 1 << 20);
});
