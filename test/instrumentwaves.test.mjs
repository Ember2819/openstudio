import assert from 'node:assert/strict';
import test from 'node:test';
import { PARAM_META } from '../src/audio/instruments.js';
import { drawbarWeights } from '../src/audio/synths.js';
import { WAVETABLES } from '../src/audio/wavetable.js';
import { harmonicCycle, morphCycle, oscillatorCycle, tableCycles, wavePath } from '../src/ui/instrumentwaves.js';

test('the oscillator scope uses the pulse phase, basic shapes and custom spectra', () => {
  const options = PARAM_META.synth.find((m) => m.key === 'wave1').options;
  const paths = options.map((name) => {
    const cycle = oscillatorCycle(name);
    assert.ok(cycle.every((v) => Number.isFinite(v) && Math.abs(v) <= 1));
    assert.ok(Math.max(...cycle.map(Math.abs)) > 0.99);
    return wavePath(cycle);
  });
  assert.equal(new Set(paths).size, options.length);
  assert.ok(oscillatorCycle('pulse25')[0] > 0.8);
  assert.ok(oscillatorCycle('pulse25')[96] < 0);
  assert.equal(oscillatorCycle('sine')[0], 0);
  assert.equal(oscillatorCycle('triangle')[48], 1);
});

test('a wavetable position interpolates adjacent normalized frames and includes both endpoints', () => {
  for (const name of WAVETABLES) {
    const cycles = tableCycles(name);
    assert.equal(morphCycle(name, 0), cycles[0]);
    assert.equal(morphCycle(name, 1), cycles.at(-1));
    const middle = morphCycle(name, 0.5);
    assert.ok(middle.every((x, i) => Math.abs(x - (cycles[3][i] + cycles[4][i]) / 2) < 1e-6), name);
  }
});

test('closing every drawbar leaves a flat line and the octave bar doubles the frequency', () => {
  const cycle = (params) => harmonicCycle(drawbarWeights(params));
  assert.ok(cycle({}).every((x) => x === 0));
  const base = cycle({ d16: 8 }), octave = cycle({ d8: 8 });
  assert.ok(octave.every((v, i) => Math.abs(v - base[i * 2 % (base.length - 1)]) < 1e-6));
});
