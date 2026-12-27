import { EFFECT_DEFS } from './audio/effects.js';
import { PresetLibrary, savedPreset, fold } from './presetlibrary.js';

// A patch describes the processor only. A key input, the slot blend,
// enabled state and automation belong to the mixer and stay connected.
const programs = {
  reverb: [
    ['Small room', { size: 0.48, pre: 0.008, damp: 0.52, mix: 0.16 }],
    ['Vocal plate', { size: 1.65, pre: 0.048, damp: 0.36, mix: 0.22 }],
    ['Dark hall', { size: 3.8, pre: 0.033, damp: 0.72, mix: 0.28 }],
    ['Large room send', { size: 2.7, pre: 0.023, damp: 0.51, mix: 1 }],
  ],
  delay: [
    ['Slapback', { mode: 'mono', time: 92, feedback: 0.09, tone: 4600, mix: 0.24 }],
    ['Dotted eighth', { sync: '1/8 dotted', feedback: 0.37, tone: 5700, mix: 0.29 }],
    ['Quarter ping-pong', { sync: '1/4', mode: 'ping-pong', feedback: 0.5, tone: 7200, mix: 0.32 }],
    ['Triplet throw', { sync: '1/4 triplet', mode: 'ping-pong', feedback: 0.68, tone: 3900, mix: 0.22 }],
    ['Dark eighth send', { sync: '1/8', feedback: 0.48, tone: 2300, mix: 1 }],
  ],
  peq: [
    ['Low cut 30 Hz', { type1: 'highpass', f1: 30, slope1: '24 dB/oct' }],
    ['Low cut 80 Hz', { type1: 'highpass', f1: 80 }],
    ['Vocal clarity', { type1: 'highpass', f1: 75, f3: 310, g3: -2.5, q3: 1.15, g6: 1.5, f7: 10500, g7: 1.8, out: -1 }],
    ['Bass definition', { type1: 'highpass', f1: 26, f2: 85, g2: 1.5, g3: -2, f5: 900, g5: 2.1, out: -1.5 }],
    ['Soften harsh highs', { f6: 4200, g6: -2.5, q6: 1.4, f7: 9400, g7: -1.8 }],
    ['Telephone', { type1: 'highpass', f1: 330, slope1: '24 dB/oct', type7: 'lowpass', f7: 3250, slope7: '24 dB/oct', f5: 1750, g5: 2.5, out: -2 }],
    ['Notch 50 Hz', { type1: 'notch', f1: 50, q1: 18, type2: 'notch', f2: 100, q2: 18 }],
    ['Notch 60 Hz', { type1: 'notch', f1: 60, q1: 18, type2: 'notch', f2: 120, q2: 18 }],
  ],
  eq: [
    ['More body', { low: 2, mid: 1, midFreq: 360, high: -0.5 }],
    ['Open top', { low: -0.5, mid: -1, midFreq: 480, high: 2 }],
    ['Less boxy', { mid: -3, midFreq: 420 }],
  ],
  filter: [
    ['Sub cut', { mode: 'highpass', cutoff: 40, res: 0.1 }],
    ['Narrow radio', { mode: 'bandpass', cutoff: 1410, res: 1.2 }],
    ['Muffled', { mode: 'lowpass', cutoff: 720, res: 0.2 }],
  ],
  analyzer: [
    ['Flat spectrum', { slope: 0 }], ['Gentle tilt', { slope: 1.5 }], ['High detail', { slope: 6 }],
  ],
  compressor: [
    ['Gentle levelling', { threshold: -16, ratio: 2, attack: 0.016, release: 0.21, gain: 1.5 }],
    ['Drum punch', { threshold: -22, ratio: 5, attack: 0.025, release: 0.085, gain: 3 }],
    ['Bus glue', { threshold: -12, ratio: 1.5, attack: 0.03, release: 0.28, gain: 0.5 }],
    ['Fast peaks', { threshold: -10, ratio: 10, attack: 0.001, release: 0.06, gain: 0 }],
  ],
  limiter: [
    ['Peak guard', { ceiling: -1, release: 0.075, gain: 0 }],
    ['Gentle lift', { ceiling: -1, release: 0.16, gain: 2 }],
  ],
  multiband: [
    ['Tight lows', { lowX: 145, highX: 2800, threshold: -22, ratio: 3, release: 0.15, low: -1.2, mix: 0.56 }],
    ['Smooth highs', { lowX: 215, highX: 5300, ratio: 1, highLinked: false, highThreshold: -30, highRatio: 5, highAttack: 0.002, highKnee: 9, highRelease: 0.09 }],
    ['Bass control', { lowX: 155, highX: 2700, ratio: 1, lowLinked: false, lowThreshold: -21, lowRatio: 3, lowAttack: 0.024, lowRelease: 0.18, low: 1.5 }],
    ['Drum parallel', { lowX: 125, highX: 3700, threshold: -32, ratio: 7, attack: 0.02, release: 0.065, low: 1, high: 1.5, mix: 0.38 }],
  ],
  sidechain: [
    ['Light ducking', { threshold: -24, ratio: 3, depth: 5, release: 0.15 }],
    ['Kick and bass', { threshold: -32, ratio: 8, depth: 12, release: 0.095 }],
    ['Long pump', { threshold: -38, ratio: 10, depth: 24, release: 0.35 }],
  ],
  gate: [
    ['Quiet room', { threshold: -52, range: 24, release: 0.18 }],
    ['Short drums', { threshold: -28, range: 58, release: 0.036 }],
  ],
  shaper: [
    ['Subtle quarter', { shape: 'Pump 1/4', depth: 0.4, smooth: 0.009 }],
    ['Eighth gate', { shape: 'Gate 1/8', depth: 1, smooth: 0.004 }],
    ['Syncopated', { shape: 'Trance 3+3+2', depth: 0.85, smooth: 0.012 }],
    ['Chopped', { shape: 'Stutter 1/32', depth: 0.9, smooth: 0.002 }],
  ],
  distortion: [
    ['Soft drive', { drive: 2.4, tone: 9600, mix: 0.28 }], ['Parallel grit', { drive: 13, tone: 4400, mix: 0.22 }],
    ['Dark fuzz', { drive: 26, tone: 2700, mix: 0.63 }],
  ],
  bitcrusher: [
    ['12-bit sampler', { bits: 12, tone: 12500 }], ['8-bit console', { bits: 8, tone: 7500, drive: 2 }],
    ['Crackle', { bits: 4, tone: 5800, mix: 0.18 }],
  ],
  chorus: [
    ['Slow ensemble', { rate: 0.28, depth: 0.72, mix: 0.23 }],
    ['Light doubling', { rate: 0.68, depth: 0.24, mix: 0.3 }], ['Wobble', { rate: 3.5, depth: 0.84, mix: 0.48 }],
  ],
  phaser: [
    ['Slow sweep', { rate: 0.14, depth: 0.72, feedback: 0.25, mix: 0.46 }],
    ['Fast phase', { rate: 1.8, depth: 0.55, feedback: 0.45, mix: 0.37 }],
  ],
  flanger: [
    ['Jet sweep', { rate: 0.18, depth: 0.78, feedback: 0.61, mix: 0.37 }],
    ['Hollow', { rate: 0.33, depth: 0.5, feedback: -0.52, mix: 0.42 }],
  ],
  tremolo: [
    ['Slow pan', { rate: 0.21, depth: 0.82, stereo: 1 }],
    ['Stereo shuffle', { rate: 3.4, depth: 0.68, stereo: 0.86 }],
    ['Fast tremolo', { rate: 7.2, depth: 0.72 }],
  ],
  stereo: [
    ['Mono check', { width: 0 }], ['Narrow', { width: 0.55 }], ['Wider', { width: 1.28 }],
  ],
  pitchshift: [
    ['Octave down', { semis: -12, window: 0.09 }], ['Octave shimmer', { semis: 12, window: 0.08, mix: 0.24 }],
    ['Fine double', { fine: -9, window: 0.062, mix: 0.36 }],
  ],
  pitchcorrect: [
    ['Gentle chromatic', { speed: 0.13, mix: 0.65 }], ['Hard chromatic', { speed: 0.002 }],
  ],
  vocoder: [
    ['Clear speech', { formant: 1, release: 0.034, sibilance: 0.54, gain: 5 }],
    ['Deep voice', { formant: -5, release: 0.075, sibilance: 0.19 }],
  ],
};

function patch(type, name, values) {
  if (!Object.hasOwn(EFFECT_DEFS, type)) throw new Error('Select an effect to save a preset.');
  return savedPreset(EFFECT_DEFS[type].params, type, name, values);
}

const factory = Object.freeze(Object.entries(programs).flatMap(([type, rows]) => rows.map(([name, overrides]) => {
  const { params } = patch(type, name, overrides);
  return Object.freeze({ type, name, params });
})));

export class EffectPresets extends PresetLibrary {
  constructor(storage) { super({ key: 'openstudio.effectPresets.1', factory, patch, storage }); }
}

export function effectPresetsFor(app, type) {
  const entries = app.effectPresets?.entries ?? factory;
  return type == null ? entries : entries.filter((item) => item.type === type);
}

export function findEffectPreset(app, type, name) {
  const key = fold(name);
  return effectPresetsFor(app, type).find((item) => fold(item.name) === key);
}

/** Project-local A/B snapshots have no dependency on the preset library.
 * Only the active settings are read by the engine or automation. */
export function effectSettings(slot) {
  const values = {};
  for (const m of EFFECT_DEFS[slot.type].params) {
    if (m.type !== 'track') values[m.key] = slot.params[m.key] ?? m.def;
  }
  return values;
}

export function compareEffect(slot, action) {
  const active = slot.compare?.active ?? 'A';
  if (active === action) return;
  const other = effectSettings(slot);
  if (action !== 'copy' && slot.compare) Object.assign(slot.params, slot.compare.other);
  slot.compare = { active: action === 'copy' ? active : action, other };
}

export function comparison(slot) {
  if (!slot.compare) return;
  const { active, other } = slot.compare;
  const changes = Object.fromEntries(Object.entries(other).filter(([k, value]) => value !== slot.params[k]));
  return { active, other: active === 'A' ? 'B' : 'A', changes };
}
