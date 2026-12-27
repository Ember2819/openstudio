import { allEnginePresets, defaultParams, ENGINES, PARAM_META } from './audio/instruments.js';
import { savedPreset, PresetLibrary } from './presetlibrary.js';

const factory = allEnginePresets().map((p) => Object.freeze({
  ...p, params: Object.freeze({ ...defaultParams(p.type), ...p.params }),
}));

export function presetsFor(app, type) {
  const entries = app.presets?.entries ?? factory;
  return type == null ? entries : entries.filter((p) => p.type === type);
}

/** Presets often omit factory defaults. An edit to one of those controls
 * is still a custom sound. Compare the entire published parameter set. */
export function matchingPreset(ch, list) {
  const meta = PARAM_META[ch.type];
  return list.find((p) => p.type === ch.type && meta.every(({ key }) => p.params[key] === ch.params[key]));
}

function patch(type, name, values) {
  if (!Object.hasOwn(ENGINES, type)) throw new Error('Choose a built-in generator to save a preset.');
  return savedPreset(PARAM_META[type], type, name, values);
}

export class InstrumentPresets extends PresetLibrary {
  constructor(storage) {
    super({ key: 'openstudio.generatorPresets.1', factory, patch, storage });
  }
}
