import test from 'node:test';
import assert from 'node:assert/strict';
import { clipEnvelope, fadeValue, scheduleClipGain } from '../src/audio/clipgain.js';

function capture(length, opts = {}, gain = 1) {
  const points = [];
  scheduleClipGain({
    setValueAtTime: (v, t) => points.push([t, v]),
    linearRampToValueAtTime: (v, t) => points.push([t, v]),
  }, 2, length, gain, opts);
  assert.equal(points[0][0], 2);
  assert.equal(points.at(-1)[1], 0);
  assert.ok(Math.abs(points.at(-1)[0] - 2 - length) < 1e-9);
  for (let i = 0; i < points.length; i++) {
    if (i) assert.ok(points[i][0] > points[i - 1][0], 'gain times must advance');
    assert.ok(points[i][1] >= 0 && points[i][1] <= gain);
  }
  return points;
}

function at(points, time) {
  const i = points.findIndex(([t]) => t >= 2 + time);
  if (!i) return points[0][1];
  const [a, x] = points[i - 1], [b, y] = points[i];
  return x + (y - x) * (2 + time - a) / (b - a);
}

test('an ordinary audio clip has a short click guard; seeking within it starts at the current gain', () => {
  assert.deepEqual(capture(2), [[2, 1], [2 + (2 - 0.006), 1], [4, 0]]);
  const tail = capture(0.003, { into: 1.997 });
  assert.ok(Math.abs(tail[0][1] - 0.5) < 1e-9);
  assert.equal(capture(0.002)[0][1], 1);
});

test('explicit fades keep their shape, even on a seek into the last ramp', () => {
  assert.deepEqual(capture(4, { fadeIn: 1, fadeOut: 1 }, 0.5), [[2, 0], [3, 0.5], [5, 0.5], [6, 0]]);
  assert.deepEqual(capture(0.5, { into: 3.5, fadeIn: 1, fadeOut: 1 }, 0.5), [[2, 0.25], [2.5, 0]]);
});

test('overlapping fades multiply through the overlap, with no jump after seeking', () => {
  const full = capture(2, { fadeIn: 2, fadeOut: 2 });
  const seek = capture(1.5, { into: 0.5, fadeIn: 2, fadeOut: 2 });
  for (let i = 0; i <= 150; i++) {
    const t = i / 100;
    const expected = (0.5 + t) * (1.5 - t) / 4;
    assert.ok(Math.abs(at(full, t + 0.5) - expected) < 0.0003);
    assert.ok(Math.abs(at(seek, t) - expected) < 0.0003);
  }
});

test('shorter sources cannot schedule a gain change beyond the end of the audible buffer', () => {
  const events = capture(0.5, { fadeIn: 6, fadeOut: 2 });
  assert.ok(events.every(([, value]) => value < 0.1));
  assert.equal(events[0][1], 0);
});

test('curved and tensioned fades follow their absolute phase on playback and seek', () => {
  for (const curve of ['linear', 'smooth', 'equalPower']) for (const tension of [-1, -0.35, 0, 0.35, 1]) {
    const opts = { fadeIn: 2.75, fadeInCurve: curve, fadeInTension: tension, fadeOut: 1.75, fadeOutCurve: 'smooth' };
    for (const into of [0, 0.11, 1.28, 2.7]) {
      const points = capture(3 - into, { ...opts, into });
      assert.ok(points.length < 300);
      for (let i = 0; i < 1000; i++) {
        const t = (3 - into) * i / 1000;
        const expected = clipEnvelope(t + into, 3, opts);
        assert.ok(Math.abs(at(points, t) - expected) < 0.0003, `${curve}, ${tension}, ${t}`);
      }
    }
  }
});

test('equal-power fades conserve power and a partial fade keeps its shape', () => {
  for (let i = 0; i <= 100; i++) {
    const f = (x) => fadeValue(x, 'equalPower');
    assert.ok(Math.abs(f(i / 100) ** 2 + f(1 - i / 100) ** 2 - 1) < 1e-12);
  }
  const points = capture(2, { fadeIn: 2, fadeInRange: [0.3, 0.8], fadeInCurve: 'smooth' });
  assert.equal(points[0][1], fadeValue(0.3, 'smooth'));
  assert.ok(Math.abs(at(points, 1) - fadeValue(0.55, 'smooth')) < 0.0003);
});
