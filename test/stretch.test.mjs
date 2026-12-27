import test from 'node:test';
import assert from 'node:assert/strict';
import { wsola, guessLoopBpm } from '../src/audio/stretch.js';

const SR = 44100;
const zeroCrossHz = (d, from, to) => { let z = 0; for (let i = from + 1; i < to; i++) if (d[i - 1] < 0 && d[i] >= 0) z++; return (z * SR) / (to - from); };

test('wsola changes the length but not the pitch', () => {
  const n = SR * 2;
  const tone = new Float32Array(n);
  for (let i = 0; i < n; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / SR);
  for (const speed of [0.8, 1.25]) {
    const [out] = wsola([tone], speed);
    assert.equal(out.length, Math.round(n / speed));
    const hz = zeroCrossHz(out, SR * 0.2, out.length - SR * 0.2);
    assert.ok(Math.abs(hz - 330) < 3, `speed ${speed}: ${hz.toFixed(1)} Hz`);
    let peak = 0;
    for (let i = SR * 0.2; i < out.length - SR * 0.2; i++) peak = Math.max(peak, Math.abs(out[i]));
    assert.ok(peak > 0.45 && peak < 0.56, `level kept: ${peak}`);
  }
});

test('wsola keeps hits where they belong in time', () => {
  const n = SR * 2;
  const clicks = new Float32Array(n);
  for (const t of [0.5, 1.0, 1.5]) for (let i = 0; i < 400; i++) clicks[Math.round(t * SR) + i] = (i % 2 ? -1 : 1) * Math.exp(-i / 80);
  const [out] = wsola([clicks], 0.5); // twice as long
  for (const t of [1.0, 2.0, 3.0]) {
    let e = 0;
    for (let i = Math.round((t - 0.03) * SR); i < Math.round((t + 0.06) * SR); i++) e = Math.max(e, Math.abs(out[i]));
    assert.ok(e > 0.3, `hit near ${t}s`);
  }
});

test('guessLoopBpm', () => {
  assert.equal(guessLoopBpm(2, 4, 120), 120);
  assert.equal(guessLoopBpm(8, 4, 130), 120);
  assert.equal(Math.round(guessLoopBpm(3.75, 4, 140)), 128);
});

test('the leading attack and regular pulse train stay sample-aligned, without repeated or skipped hits', () => {
  for (const rate of [8000, 44100, 96000]) {
    const impulses = new Float32Array(rate);
    const hits = [];
    for (let i = 0; i < rate; i += Math.round(rate * 0.192)) { hits.push(i); impulses[i] = 1; }
    for (const speed of [0.5, 0.8, 1.25, 2]) {
      const [data] = wsola([impulses], speed, null, rate);
      const output = [];
      for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 1e-6) output.push(i);
      assert.deepEqual(output, hits.map((i) => Math.round(i / speed)));
      assert.ok(output.every((i) => data[i] === 1));
    }
  }
});

test('opposite-polarity stereo retains pitch, phase and level', () => {
  for (const rate of [16000, 44100, 96000]) {
    const tone = Float32Array.from({ length: rate }, (_, i) => Math.sin(i * Math.PI * 2 * 441 / rate) / 2);
    for (const ratio of [0.75, 1.25, 2]) {
      const [l, r] = wsola([tone, tone.map((x) => -x)], ratio, null, rate);
      let power = 0, cycles = 0;
      const a = Math.floor(l.length * 0.1), b = l.length - a;
      for (let i = a; i < b; i++) {
        assert.equal(l[i] + r[i], 0);
        power += l[i] * l[i];
        if (l[i] >= 0 && l[i - 1] < 0) cycles++;
      }
      assert.ok(Math.abs(cycles * rate / (b - a) - 441) < 3, `pitch at ${rate} Hz, speed ${ratio}`);
      assert.ok(Math.abs(power / (b - a) - 0.125) < 0.01, `level at ${rate} Hz, speed ${ratio}`);
    }
  }
});

test('a variable time map positions attacks through both slower and faster sections', () => {
  const rate = 24000;
  const pulses = new Float32Array(rate);
  for (let i = 0; i < rate; i += 3000) pulses[i] = 1;
  const [out] = wsola([pulses], 1, { duration: 1.25, anchors: [
    { time: 0, source: 0, rate: 0.5 }, { time: 1, source: 0.5, rate: 2 },
  ] }, rate);
  assert.equal(out.length, 30000);
  const hits = [];
  for (let i = 0; i < out.length; i++) if (out[i] > 1e-6) hits.push(i);
  assert.deepEqual(hits, [0, 6000, 12000, 18000, 24000, 25500, 27000, 28500]);
});

test('very short recordings keep both endpoints and cannot read outside their extent', () => {
  for (const n of [1, 2, 3, 4, 5, 8, 15, 104, 331, 774, 2000]) {
    const data = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.3) + 0.5);
    for (const speed of [0.2, 0.5, 1.3, 1.994, 4]) {
      const [out] = wsola([data], speed);
      assert.equal(out[0], data[0]);
      if (out.length > 8) assert.equal(out.at(-1), data.at(-1));
      assert.ok(out.every(Number.isFinite));
    }
  }
});
