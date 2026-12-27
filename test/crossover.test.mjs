import assert from 'node:assert/strict';
import test from 'node:test';
import { crossoverFrames, crossoverKernel } from '../src/audio/crossover.js';
import { defaultLatency, effectLatency } from '../src/audio/latency.js';

function response(h, sr, f) {
  const center = h.length >>> 1;
  const w = 2 * Math.PI * f / sr;
  let total = h[center];
  for (let k = 1; k <= center; k++) total += 2 * h[center + k] * Math.cos(w * k);
  return total;
}

for (const rate of [8000, 11025, 22050, 32000, 44100, 48000, 88200, 96000]) {
  test('complementary crossover coefficients and compensation at ' + rate + ' Hz', () => {
    const profile = defaultLatency(rate);
    const delay = crossoverFrames(rate);
    assert.equal(effectLatency('multiband', profile), profile.compressor + delay);
    for (const freq of [60, 60.3, 107, 150, 200, 819, 1000, 1515, rate / 4, 4321, 8100, 12000, rate / 2 - 60]) {
      const taps = crossoverKernel(rate, freq);
      assert.equal(taps.length, delay * 2 + 1);
      assert.deepEqual(taps.slice().reverse(), taps);
      assert.ok(Math.abs(response(taps, rate, 0) - 1) < 1e-6);
      assert.ok(Math.abs(response(taps, rate, rate / 2)) < 1e-6);
      assert.ok(Math.abs(response(taps, rate, Math.min(rate / 2 - 60, freq)) - 0.5) < 1e-6);
    }
    const a = crossoverKernel(rate, 230), b = crossoverKernel(rate, 1680);
    for (let i = 0; i < a.length; i++) {
      const low = a[i], mid = b[i] - a[i], high = Number(i === delay) - b[i];
      assert.equal(low + mid + high, Number(i === delay));
    }
  });
}
