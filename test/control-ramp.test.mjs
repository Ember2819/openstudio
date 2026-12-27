import test from 'node:test';
import assert from 'node:assert/strict';
import { curveAt, CURVES, isPeriodic, splitCurve } from '../src/automationcurve.js';
import { controlRamps } from '../src/audio/control-ramp.js';
import { faderToGain, channelGain } from '../src/util.js';

function events(points, target, start = 0, end = 1) {
  const spans = [];
  controlRamps(points, start, end, target, 0.125, 48000, (x, y, next = x, last = y) => spans.push({ x, y, next, last }));
  return spans;
}

const identity = (x) => x;

test('fitted ramps follow the actual fader law, bends, periodic extrema and exact jumps', () => {
  for (const curve of CURVES) for (const [kind, param, level] of [
    ['channel', 'vol', channelGain], ['mixer', 'vol', faderToGain], ['mixer', 'pan', identity],
  ]) {
    const a = { x: 0, y: 0.01, curve }, b = { x: 1, y: 0.99 };
    if (isPeriodic(curve)) a.cycles = 3;
    else if (curve !== 'hold') a.tension = -0.82;
    const pts = [a, b];
    splitCurve(pts, 0.578125);
    const spans = events(pts, { kind, param }, 0.104, 1);
    assert.ok(spans.length < 360);
    let max = 0, i = 0;
    for (let j = 0; j < 4400; j++) {
      const x = 0.104 + (1 - 0.104) * j / 4400;
      while (i + 1 < spans.length && x >= spans[i + 1].x) i++;
      const { x: from, y, next, last } = spans[i];
      const fraction = next > from ? (x - from) / (next - from) : 0;
      const got = level(y) + (level(last) - level(y)) * fraction;
      const error = Math.abs(got - level(curveAt(pts, x)));
      max = Math.max(max, error);
    }
    assert.ok(max < 0.001, kind + ' ' + param + ' ' + curve + ' ' + max);
  }
});

test('a constant pan has no redundant ramps and a straight one uses just one ramp', () => {
  const target = { kind: 'mixer', param: 'pan' };
  assert.deepEqual(events([{ x: 0, y: 0.3 }], target), [{ x: 0, y: 0.3, next: 0, last: 0.3 }]);
  assert.deepEqual(events([{ x: 0, y: 0 }, { x: 1, y: 1 }], target), [{ x: 0, y: 0, next: 1, last: 1 }]);
});

test('effect setters sample the interior of each ramp but never interpolate jumps', () => {
  const pts = [{ x: 0, y: 0, curve: 'pulse', cycles: 3 }, { x: 0.5, y: 1 }, { x: 1, y: 0 }];
  const result = events(pts, { kind: 'fx' });
  assert.deepEqual(result.slice(0, 6).map((c) => c.x), [0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  assert.deepEqual(result.slice(0, 6).map((c) => c.y), [0, 1, 0, 1, 0, 1]);
  assert.ok(result.at(-1).y > 0 && result.at(-1).y < 0.5);
});
