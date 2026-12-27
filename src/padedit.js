import { LAYER_LIMIT, PAD_COUNT, makeLayer, patchPad, spreadLayers } from './audio/pads.js';

/** Rack drops only fill empty pads. Dropping on an individual pad targets it
 * explicitly. Validate the entire group before adding any samples. */
export function padDestinations(pads, start, count, mode) {
  if (!Number.isInteger(count) || count < 1) return [];
  if (mode === 'empty') {
    const free = pads.flatMap((p, i) => p.layers.length ? [] : [i]);
    if (count > free.length) throw new RangeError(`This kit has ${free.length} empty pads. Drop fewer files or choose pads in the editor.`);
    return free.slice(0, count);
  }
  if (!Number.isInteger(start) || start < 0 || start >= PAD_COUNT) throw new RangeError('Choose a pad to load.');
  if (mode === 'map') {
    if (start + count > PAD_COUNT) throw new RangeError(`Only ${PAD_COUNT - start} pads fit from here. Start on an earlier pad or load fewer files.`);
    return Array.from({ length: count }, (_, i) => start + i);
  }
  if (!['append', 'spread'].includes(mode)) throw new RangeError('Unknown pad import mode.');
  const total = count + (mode === 'append' ? pads[start].layers.length : 0);
  if (total > LAYER_LIMIT) throw new RangeError(`A pad can play up to ${LAYER_LIMIT} layers.`);
  return [start];
}

export function importPadFiles(store, ch, index, files, mode) {
  const targets = padDestinations(ch.pads, index, files.length, mode);
  if (!targets.length) return [];
  return store.transaction(() => {
    const layers = files.map((f) => makeLayer({ sampleId: f.id ?? store.addSample(f.name, f.data, f.buffer) }));
    const next = ch.pads.slice();
    for (const [i, target] of targets.entries()) {
      const pad = ch.pads[target];
      if (mode === 'append') next[target] = { ...pad, layers: [...pad.layers, ...layers] };
      else if (mode === 'spread') next[target] = { ...pad, layers: spreadLayers(layers) };
      else next[target] = { ...pad, name: '', layers: [layers[i]] };
    }
    store.setPads(ch.id, next);
    return targets;
  });
}

/** Learn is all-or-nothing. Do not displace any current assignment until a
 * complete set of distinct keys has arrived. */
export function mapPadKeys(store, pads, first, keys) {
  if (!keys.length || new Set(keys).size !== keys.length) throw new RangeError('Play a different MIDI note for each pad.');
  return keys.reduce((map, key, i) => patchPad(store, map, first + i, { key }), pads);
}
