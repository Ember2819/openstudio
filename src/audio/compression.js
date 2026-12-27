import { crossover, crossoverFrames } from './crossover.js';
import { alignLink } from './latency.js';

export const kneeControl = { key: 'knee', label: 'Knee', min: 0, max: 30, def: 6, fmt: (v) => `${v.toFixed(1)} dB` };
export const bands = ['low', 'mid', 'high'];
export const bandName = (key) => key[0].toUpperCase() + key.slice(1);
export const bandKey = (band, key) => band + bandName(key);
export const controls = [
  { key: 'threshold', label: 'Threshold', min: -60, max: 0, def: -24, fmt: (v) => `${v.toFixed(0)} dB` },
  { key: 'ratio', label: 'Ratio', min: 1, max: 20, def: 4, fmt: (v) => `${v.toFixed(1)}:1` },
  kneeControl,
  { key: 'attack', label: 'Attack', min: 0.001, max: 0.2, def: 0.005, log: true, fmt: (v) => `${(v * 1000).toFixed(1)} ms` },
  { key: 'release', label: 'Release', min: 0.02, max: 1, def: 0.12, log: true, fmt: (v) => `${(v * 1000).toFixed(0)} ms` },
];
export const multibandParams = [
  ...controls,
  ...bands.flatMap((band) => [
    { key: band + 'Mode', label: bandName(band) + ' band', type: 'select', options: ['compress', 'bypass', 'mute'], def: 'compress' },
    { key: band + 'Linked', label: bandName(band) + ' follows shared controls', type: 'toggle', def: true },
    ...controls.map((m) => ({ ...m, key: bandKey(band, m.key), label: bandName(band) + ' ' + m.label.toLowerCase(), short: m.label })),
  ]),
];

// Detaching starts with the sound that was playing, including any shared
// changes in this edit. Explicit band values take precedence in either order.
export function separateBand(p, band) {
  return Object.fromEntries(controls.map(({ key }) => [bandKey(band, key), p[key]]));
}

// Web Audio's static characteristic. Solve the knee once for the meter
// overlay and use the same curve when cancelling automatic makeup.
export function compressorCurve(threshold, knee, ratio) {
  if (!knee) return (db) => db < threshold ? db : threshold + (db - threshold) / ratio;
  const lin = (d) => Math.pow(10, d / 20);
  const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
  const thr = lin(threshold);
  const slope = 1 / ratio;
  const kneeCurve = (x, k) => (x < thr ? x : thr + (1 - Math.exp(-k * (x - thr))) / k);
  const slopeAt = (x, k) => {
    if (x < thr) return 1;
    const x2 = x * 1.001;
    return (db(kneeCurve(x2, k)) - db(kneeCurve(x, k))) / (db(x2) - db(x));
  };
  const kneeThr = lin(threshold + knee);
  let minK = 0.1;
  let maxK = 10000;
  let k = 5;
  for (let i = 0; i < 15; i++) {
    if (slopeAt(kneeThr, k) < slope) maxK = k; else minK = k;
    k = Math.sqrt(minK * maxK);
  }
  const kneeDb = db(kneeCurve(kneeThr, k));
  return (input) => input < threshold ? input : input >= threshold + knee
    ? kneeDb + slope * (input - threshold - knee)
    : db(kneeCurve(lin(input), k));
}

// The node makes up 60% of what the curve takes off a full-scale input.
export function compressorMakeupDb(threshold, knee, ratio) {
  return -0.6 * compressorCurve(threshold, knee, ratio)(0);
}

// The shaper's amplitude taps run from 0 to 1, with a final clamp past 1.
export function softLimit(amplitude, peak, softness) {
  const knee = peak * (1 - softness);
  if (amplitude <= knee) return amplitude;
  if (!softness) return peak;
  return knee + (peak - knee) * Math.tanh((Math.min(1, amplitude) - knee) / (peak - knee));
}

export function transferCurve(type, p) {
  if (type === 'limiter') {
    const curve = compressorCurve(p.ceiling, 0, 20), peak = 10 ** (p.ceiling / 20);
    return (input) => 20 * Math.log10(softLimit(10 ** (curve(input + p.gain) / 20), peak, p.softness));
  }
  const curve = compressorCurve(p.threshold, p.knee, p.ratio);
  return (input) => curve(input) + p.gain;
}

// Split by subtraction: L + (H − L) + (delayed input − H). Uncompressed
// bands add back to the delayed waveform, including while sweeping a split.
// A matched clean path makes bypass independent of compressor release time.
export function createMultiband(ctx, p, delay, mixer) {
  const frames = crossoverFrames(ctx.sampleRate);
  const total = delay || frames + Math.floor(ctx.sampleRate * 0.006);
  const m = mixer(ctx, total);
  const low = crossover(ctx, m.input, p.lowX);
  const high = crossover(ctx, m.input, p.highX);
  const strips = bands.map((band) => {
    const source = ctx.createGain(), comp = ctx.createDynamicsCompressor();
    const clean = ctx.createGain(), makeup = ctx.createGain();
    source.connect(comp).connect(makeup).connect(m.wet);
    alignLink(ctx, null, source, clean, total - frames);
    clean.connect(m.wet);
    return { band, source, comp, clean, makeup };
  });
  const subtract = (from, to) => {
    const inverse = ctx.createGain();
    inverse.gain.value = -1;
    from.connect(inverse).connect(to);
  };
  low.output.connect(strips[0].source);
  high.output.connect(strips[1].source);
  subtract(low.output, strips[1].source);
  alignLink(ctx, null, m.input, strips[2].source, frames);
  subtract(high.output, strips[2].source);
  m.wet.connect(m.output);
  let solo = null;
  function apply() {
    low.tune(p.lowX);
    high.tune(p.highX);
    for (const { band, comp, clean, makeup } of strips) {
      const linked = p[band + 'Linked'];
      const get = (key) => p[linked ? key : bandKey(band, key)];
      const threshold = get('threshold'), knee = get('knee'), ratio = get('ratio');
      comp.threshold.value = threshold;
      comp.knee.value = knee;
      comp.ratio.value = ratio;
      comp.attack.value = get('attack');
      comp.release.value = get('release');
      const mode = p[band + 'Mode'];
      const active = solo ? solo === band : mode !== 'mute';
      const auto = compressorMakeupDb(threshold, knee, ratio);
      clean.gain.value = active && mode === 'bypass' ? 1 : 0;
      makeup.gain.value = active && mode !== 'bypass' ? 10 ** ((p[band] - auto) / 20) : 0;
    }
    m.dry.gain.value = solo ? 0 : 1 - p.mix;
    m.wet.gain.value = solo ? 1 : p.mix;
  }
  apply();
  return {
    input: m.input, output: m.output, params: p, dynamics: strips.map((s) => s.comp),
    set(k, v) { p[k] = v; apply(); },
    audition(band) { solo = band; apply(); },
    dispose() { low.dispose(); high.dispose(); },
  };
}
