import { arr, bool, choice, COLOR, int, maybe, num, obj, PITCH, ref, str } from '../schema.js';
import { channelOf, fail, parsePitch } from '../helpers.js';
import { LAYER_LIMIT, PAD_COUNT, PAD_MODES, makeLayer, padNumber, patchPad, spreadLayers } from '../../audio/pads.js';
import { DRUM_VOICES } from '../../audio/instruments.js';
import { MIXER_TRACKS } from '../../state.js';
import { projectRevision } from '../revision.js';

export const padSlot = {
  type: ['integer', 'string'], minimum: 1, maximum: PAD_COUNT, pattern: '^[AaBb](?:[1-9]|1[0-6])$',
  description: 'Pad number 1–32 or bank position A1–A16 / B1–B16, counted from the lower left',
};
export const padIndex = (pad) => typeof pad === 'number' ? pad - 1 : (pad[0].toUpperCase() === 'A' ? 0 : 16) + Number(pad.slice(1)) - 1;
const mix = {
  gain: num('Linear gain, 1 = unity', { minimum: 0, maximum: 2 }),
  pan: num('Stereo position, -1 left, +1 right', { minimum: -1, maximum: 1 }),
  tune: num('Tuning in semitones', { minimum: -24, maximum: 24 }),
};
const layer = obj({
  sample: int('Existing sample ID from import_sample or get_project'),
  voice: choice(DRUM_VOICES, 'Built-in drum voice instead of a sample'),
  min: int('First MIDI velocity, inclusive (default 1)', { minimum: 1, maximum: 127 }),
  max: int('Last MIDI velocity, inclusive (default 127)', { minimum: 1, maximum: 127 }),
  ...mix,
  start: num('Sample start fraction', { minimum: 0, maximum: 1 }),
  end: num('Sample end fraction', { minimum: 0, maximum: 1 }),
  reverse: bool('Reverse this sample before trimming'),
});
const settings = obj({
  pad: padSlot,
  key: { ...PITCH, description: 'MIDI trigger note. If in use, swap keys with that pad.' },
  name: str('Pad label, empty for the first layer name', { maxLength: 128 }),
  color: maybe(COLOR),
  ...mix,
  mute: bool('Mute this pad'),
  solo: bool('Solo within this kit'),
  cut: int('Cut group sent on each strike, 0 off', { minimum: 0, maximum: PAD_COUNT }),
  cutBy: int('Stop this pad when another strike sends this group, 0 off', { minimum: 0, maximum: PAD_COUNT }),
  gate: bool('Release on key-up or at note end. Default false for one-shot playback.'),
  mixer: maybe(int('Override the kit output, 0 for master, null to follow the kit', { minimum: 0, maximum: MIXER_TRACKS - 1 })),
  mode: choice(PAD_MODES, 'Play all matching layers, cycle through them, or pick randomly without repeating'),
  layers: arr(layer, 'Replace this pad’s layers, or pass [] to remove its sound', { maxItems: LAYER_LIMIT }),
  spread: bool('Divide the velocity range evenly among the layers in order'),
}, ['pad']);

function kit(store, id) {
  const ch = channelOf(store, id);
  if (ch.type !== 'pads') fail('Choose a drum pad channel or use add_channel with type "pads".');
  return ch;
}

function describe(pads, index) {
  const { layers, ...pad } = pads[index];
  return {
    pad: padNumber(index), ...pad,
    layers: layers.map(({ sampleId, ...props }) => sampleId == null ? props : { ...props, sample: sampleId }),
  };
}

export const tools = [
  {
    name: 'get_pads',
    title: 'Inspect drum pads',
    description: 'Read trigger notes, layers, mixer outputs, mute, solo and choke groups. Read one pad or one bank, or omit both for the whole kit. Returned pad objects can be edited and sent to set_pads.',
    inputSchema: obj({ channel: ref('Drum pad channel (default selected)'), pad: padSlot, bank: choice(['A', 'B'], 'Bank to inspect') }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Inspect drum pads' },
    run(a, { store }) {
      const ch = kit(store, a.channel);
      if (a.pad != null && a.bank != null) fail('Choose either pad or bank.');
      const start = a.pad != null ? padIndex(a.pad) : a.bank === 'B' ? 16 : 0;
      const count = a.pad != null ? 1 : a.bank ? 16 : PAD_COUNT;
      return { channel: ch.id, revision: projectRevision(store), pads: Array.from({ length: count }, (_, i) => describe(ch.pads, start + i)) };
    },
  },
  {
    name: 'set_pads',
    title: 'Edit drum pads',
    description: 'Patch one or more drum pads in a single undo step. Unspecified pad properties stay unchanged. Each layer uses either a built-in drum voice or an existing sample ID. Supports apply_edits and its dry run. Use set_notes with the mapped MIDI keys to play the kit.',
    inputSchema: obj({
      channel: ref('Drum pad channel (default selected)'),
      pads: arr(settings, 'One edit per pad', { minItems: 1, maxItems: PAD_COUNT }),
      expectedRevision: str('Require this revision from get_pads or get_project', { minLength: 1, maxLength: 128 }),
    }, ['pads']),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, title: 'Edit drum pads' },
    run(a, { store }) {
      if (a.expectedRevision && projectRevision(store) !== a.expectedRevision) fail('Project revision mismatch. Read the pads again.');
      const ch = kit(store, a.channel);
      let pads = ch.pads;
      const keys = new Set(), slots = new Set();
      for (const { pad, layers, spread, ...updates } of a.pads) {
        const i = padIndex(pad);
        if (slots.has(i)) fail(`Pad ${padNumber(i)} appears twice. Combine its changes in one entry.`);
        slots.add(i);
        if (updates.key != null) {
          updates.key = parsePitch(updates.key);
          if (keys.has(updates.key)) fail('Two pads cannot share the same trigger key.');
          keys.add(updates.key);
        }
        if (layers) updates.layers = layers.map(({ sample, ...props }) => {
          if (sample == null && (props.reverse || props.start || (props.end != null && props.end !== 1))) fail('Only sampled layers can be trimmed or reversed.');
          return makeLayer(sample == null ? props : { sampleId: sample, ...props });
        });
        if (spread) updates.layers = spreadLayers(updates.layers ?? pads[i].layers);
        pads = patchPad(store, pads, i, updates);
      }
      const changed = [];
      for (let i = 0; i < pads.length; i++) if (JSON.stringify(pads[i]) !== JSON.stringify(ch.pads[i])) changed.push(describe(pads, i));
      if (changed.length) store.setPads(ch.id, pads);
      return { channel: ch.id, changed: changed.length, pads: changed, ...(store.editing ? {} : { revision: projectRevision(store) }) };
    },
  },
];
