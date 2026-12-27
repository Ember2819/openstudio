import { waveCoefficients } from '../audio/dsp.js';
import { frameWeights, FRAMES } from '../audio/wavetable.js';

const samples = 192;
const oscillators = new Map(), tables = new Map();

/** One cycle before filtering. Web Audio normalizes each PeriodicWave
 * separately, so interpolate the normalized frames, not the harmonics. */
export function harmonicCycle(imag, real) {
  const values = new Float32Array(samples + 1);
  let peak = 0;
  for (let i = 0; i <= samples; i++) {
    const phase = 2 * Math.PI * i / samples;
    let v = 0;
    for (let n = 1; n < imag.length; n++) {
      if (imag[n]) v += Math.sin(phase * n) * imag[n];
      if (real?.[n]) v += Math.cos(phase * n) * real[n];
    }
    values[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  if (peak) for (let i = 0; i <= samples; i++) values[i] /= peak;
  return values;
}

export function oscillatorCycle(name) {
  if (!oscillators.has(name)) {
    const basic = {
      sine: (t) => Math.sin(2 * Math.PI * t),
      triangle: (t) => 1 - 4 * Math.abs(((t + 0.25) % 1) - 0.5),
      sawtooth: (t) => 2 * ((t + 0.5) % 1) - 1,
      square: (t) => t % 1 < 0.5 ? 1 : -1,
    };
    if (basic[name]) oscillators.set(name, Float32Array.from({ length: samples + 1 }, (_, i) => basic[name](i / samples)));
    else {
      const { imag, real } = waveCoefficients(name);
      oscillators.set(name, harmonicCycle(imag, real));
    }
  }
  return oscillators.get(name);
}

export function tableCycles(table) {
  if (!tables.has(table)) tables.set(table,
    Array.from({ length: FRAMES }, (_, i) => harmonicCycle(frameWeights(table, i))));
  return tables.get(table);
}

export function morphCycle(table, position) {
  const frames = tableCycles(table);
  const x = position * (FRAMES - 1);
  const lo = Math.floor(x), hi = Math.ceil(x);
  if (hi === lo) return frames[lo];
  return frames[lo].map((v, i) => v + (frames[hi][i] - v) * (x - lo));
}

export function wavePath(values, cycles = 1, width = 200, middle = 32, height = 24) {
  const last = (values.length - 1) * cycles;
  let d = '';
  for (let i = 0; i <= last; i++) {
    const value = values[i % (values.length - 1)];
    d += (i ? 'L' : 'M') + (i * width / last).toFixed(2) + ' ' + (middle - height * value).toFixed(2);
  }
  return d;
}
