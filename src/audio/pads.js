import { DRUMS } from './drums.js';
import { clamp } from '../util.js';

export const PAD_COUNT = 32;
export const LAYER_LIMIT = 32;
export const PAD_MODES = ['stack', 'cycle', 'random'];

// The first bank follows the GM drum keys starting at C3. The second bank
// stays free for sample drops. Key numbers are mappings, not transpositions.
const kit = [
  ['Kick', 'kick', 0, '#dc8666'], ['Rim', 'rim'], ['Snare', 'snare', 0, '#e1a960'], ['Clap', 'clap'],
  ['Snare 2', 'snarefat'], ['Low tom', 'tom', -7], ['Closed hat', 'hat', 0, '#63b9ae'], ['Floor tom', 'tom', -4],
  ['Pedal hat', 'hatpedal', 0, '#63b9ae'], ['Mid tom', 'tom'], ['Open hat', 'openhat', 0, '#63b9ae'], ['High tom', 'tom', 3],
  ['Rack tom', 'tom', 5], ['Crash', 'crash', 0, '#89aae0'], ['High tom 2', 'tom', 7], ['Ride', 'ride', 0, '#89aae0'],
];

export function emptyPad(key) {
  return {
    key, name: '', color: null, gain: 1, pan: 0, tune: 0, mute: false, solo: false,
    cut: 0, cutBy: 0, gate: false, mixer: null, mode: 'stack', layers: [],
  };
}

export function makeLayer(source) {
  return { min: 1, max: 127, gain: 1, pan: 0, tune: 0, reverse: false, start: 0, end: 1, ...source };
}

export function makePads(empty = false) {
  return Array.from({ length: PAD_COUNT }, (_, i) => {
    const pad = emptyPad(36 + i);
    if (empty || !kit[i]) return pad;
    const [name, voice, tune = 0, color = null] = kit[i];
    if (['hat', 'hatpedal', 'openhat'].includes(voice)) pad.cut = pad.cutBy = 1;
    return { ...pad, name, tune, color, layers: [makeLayer({ voice })] };
  });
}

export const defaultPadKey = (pads) => (pads.find((p) => p.layers.length) ?? pads[0]).key;

export function padNumber(index) { return (index < 16 ? 'A' : 'B') + (index % 16 + 1); }

export function padName(store, pad) {
  const layer = pad.layers[0];
  return pad.name || layer?.voice || store.samples.get(layer?.sampleId)?.name?.replace(/\.[^.]+$/, '') || '';
}

const within = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const indexOf = (v, count) => Number.isInteger(v) && v >= 0 && v < count;
const validMix = (x) => within(x.gain, 0, 2) && within(x.pan, -1, 1) && within(x.tune, -24, 24);

/** Validate complete patches before a project, pad import or agent edit is committed. */
export function checkPads(store, pads) {
  if (!Array.isArray(pads) || pads.length !== PAD_COUNT) throw new RangeError('A drum kit has two banks of 16 pads.');
  const assigned = new Set();
  for (const [i, p] of pads.entries()) {
    const error = (reason) => { throw new RangeError('Pad ' + padNumber(i) + ' ' + reason); };
    if (!p || !indexOf(p.key, 128)) error('needs a MIDI note from 0 to 127.');
    if (assigned.has(p.key)) error('has a key already assigned to another pad.');
    assigned.add(p.key);
    if (typeof p.name !== 'string' || p.name.length > 128 || (p.color != null && (typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)))) error('has an invalid name or color.');
    if (!validMix(p) || ![p.mute, p.solo, p.gate].every((v) => typeof v === 'boolean')) error('has invalid volume, pan, tuning or switches.');
    if (p.mixer != null && !indexOf(p.mixer, store.project.mixer.length)) error('needs a valid mixer track.');
    if (!indexOf(p.cut, PAD_COUNT + 1) || !indexOf(p.cutBy, PAD_COUNT + 1)) error('needs a cut group between 0 and 32.');
    if (!PAD_MODES.includes(p.mode)) error('needs stack, cycle or random playback.');
    if (!Array.isArray(p.layers) || p.layers.length > LAYER_LIMIT) error('can have up to 32 layers.');
    for (const layer of p.layers) {
      if (!layer || (layer.voice == null) === (layer.sampleId == null)) error('needs one sample or drum voice per layer.');
      if (layer.sampleId != null && !store.samples.has(layer.sampleId)) error('references a missing sample.');
      if (layer.voice != null && (typeof layer.voice !== 'string' || !Object.hasOwn(DRUMS, layer.voice))) error('uses an unknown drum voice.');
      if (!indexOf(layer.min, 128) || !indexOf(layer.max, 128) || layer.min < 1 || layer.min > layer.max) error('needs a velocity range inside 1–127.');
      if (!validMix(layer) || typeof layer.reverse !== 'boolean') error('has invalid layer settings.');
      if (!within(layer.start, 0, 1) || !within(layer.end, 0, 1) || layer.start >= layer.end) error('needs a sample start before its end.');
    }
  }
  return pads;
}

/** A key reassignment swaps the previous mapping so both pads remain reachable. */
export function patchPad(store, pads, index, changes) {
  if (!indexOf(index, pads.length)) throw new RangeError('Choose a pad from 1 to 32.');
  const next = pads.slice();
  const current = pads[index];
  if (changes.key != null && changes.key !== current.key) {
    const other = pads.findIndex((p) => p.key === changes.key);
    if (other >= 0) next[other] = { ...pads[other], key: current.key };
  }
  next[index] = { ...current, ...changes };
  return checkPads(store, next);
}

export function spreadLayers(layers) {
  const edge = (i) => Math.round(i * 127 / layers.length);
  return layers.map((layer, i) => ({ ...layer, min: 1 + edge(i), max: edge(i + 1) }));
}

export function padAudible(pads, pad) {
  return !pad.mute && (pad.solo || !pads.some((p) => p.solo));
}

/** State belongs to the engine and to a particular set of overlapping
 * velocity layers. A quiet hit never advances a loud variation. */
export function padLayers(pad, velocity, history, random) {
  if (!(velocity > 0)) return [];
  const value = clamp(Math.round(127 * velocity), 1, 127);
  const hits = [];
  pad.layers.forEach((layer, i) => { if (value >= layer.min && value <= layer.max) hits.push(i); });
  if (hits.length < 2 || pad.mode === 'stack') return hits.map((i) => pad.layers[i]);
  let recent = history.get(pad);
  if (!recent) { recent = new Map(); history.set(pad, recent); }
  const group = hits.join(',');
  const last = recent.get(group);
  let which = ((last ?? -1) + 1) % hits.length;
  if (pad.mode === 'random') {
    which = Math.floor(random() * (hits.length - (last == null ? 0 : 1)));
    if (last != null && which >= last) which++;
  }
  recent.set(group, which);
  return [pad.layers[hits[which]]];
}
