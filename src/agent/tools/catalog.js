import { choice, int, obj, str } from '../schema.js';
import { fail } from '../helpers.js';
import { paramReference } from '../describe.js';
import { DRUM_KIT, PARAM_META, allEnginePresets } from '../../audio/instruments.js';
import { effectPresetsFor } from '../../effectpresets.js';
import { EFFECT_DEFS } from '../../audio/effects.js';
import { MIXER_TRACKS } from '../../state.js';

const effectReference = () => Object.entries(EFFECT_DEFS).map(([type, def]) => ({
  type, name: def.name,
  ...(type === 'multiband' ? {
    note: 'Bands use shared threshold, ratio, knee, attack and release until detached. Set lowLinked, midLinked or highLinked to false to copy the shared controls, then override individual keys such as lowRatio in the same edit. Each gain and mode is always independent. Bypass skips both compression and gain.',
  } : {}),
  params: def.params.map((m) => ({
    key: m.key, label: m.label, ...(m.type === 'toggle' ? { type: 'boolean' } : m.options ? { options: m.options } : { min: m.min, max: m.max }), default: m.def, ...(m.log ? { logarithmic: true } : {}),
  })),
}));

const TARGET_FORMATS = [
  { kind: 'mixer', fields: '{ kind: "mixer", track, param: "vol" | "pan" }', note: 'Mixer track fader / pan. vol is 0-1 (0.8 = 0 dB), pan is -1..1.' },
  { kind: 'channel', fields: '{ kind: "channel", id, param: "vol" | "pan" }', note: 'Channel volume (0-1) / pan.' },
  { kind: 'send', fields: '{ kind: "send", track, to }', note: 'Level of an existing insert send (0–1, unity at 0.8).' },
  { kind: 'slotMix', fields: '{ kind: "slotMix", track, slot }', note: 'Dry to wet blend of an occupied slot (0–1, 1 = processed signal).' },
  { kind: 'fx', fields: '{ kind: "fx", track, slot, key }', note: 'A parameter of the effect in a mixer slot; see list_catalog kind "effects" for keys and ranges.' },
  { kind: 'chparam', fields: '{ kind: "chparam", id, key }', note: 'A numeric instrument parameter of a channel; see list_catalog kind "channel_params".' },
  { kind: 'tempo', fields: '{ kind: "tempo" }', note: 'Song tempo, 40-240 BPM. After a tempo clip ends the song stays at its last tempo; before the first one it plays at the project tempo.' },
];

export const tools = [
  {
    name: 'list_catalog',
    title: 'List catalog',
    description: 'Look up what can be added or tuned. kind: "instruments" (General MIDI sounds for add_channel type "instrument"; filter with query/family), "drum_kits" (kits and their pieces; pass query to see the pieces of matching kits), "synth_presets", "effect_presets", "drum_voices" (built-in synthesized drums), "effects" (mixer effects and their parameter ranges), "channel_params" (instrument parameters per channel type), "automation_targets" (target formats).',
    inputSchema: obj({
      kind: choice(['instruments', 'drum_kits', 'synth_presets', 'effect_presets', 'drum_voices', 'effects', 'channel_params', 'automation_targets'], 'What to list'),
      query: str('Case-insensitive text to match in names'),
      source: choice(['factory', 'saved'], 'For synth_presets or effect_presets. Default both.'),
      effect: choice(Object.keys(EFFECT_DEFS), 'Filter effect_presets by effect type'),
      family: str('For instruments: a family such as "Piano", "Strings", "Synth lead"'),
      limit: int('Maximum rows for instruments (default 60) or presets (default all)', { minimum: 1, maximum: 500 }),
    }, ['kind']),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'List catalog' },
    run(a, app) {
      if (a.source && !['synth_presets', 'effect_presets'].includes(a.kind)) fail('source is only for synth_presets or effect_presets.');
      if (a.effect && a.kind !== 'effect_presets') fail('effect is only for effect_presets.');
      const q = a.query?.trim().toLowerCase();
      const has = (s) => !q || s.toLowerCase().includes(q);
      switch (a.kind) {
        case 'instruments': {
          const cat = app.actions.catalog() ?? fail('The instrument bank is still loading (or missing — run "npm run assets"). Try again in a moment.');
          const fam = a.family?.trim().toLowerCase();
          const rows = [];
          for (const f of cat.families) {
            if (fam && !f.name.toLowerCase().includes(fam)) continue;
            for (const p of f.presets) if (has(p.name) || has(f.name)) rows.push({ family: f.name, name: p.name, bank: p.bank, program: p.program });
          }
          const limit = a.limit ?? 60;
          return { families: cat.families.map((f) => f.name), total: rows.length, instruments: rows.slice(0, limit), ...(rows.length > limit ? { note: `Showing ${limit} of ${rows.length}; narrow with query or family.` } : {}) };
        }
        case 'drum_kits': {
          const cat = app.actions.catalog() ?? fail('The instrument bank is still loading (or missing — run "npm run assets"). Try again in a moment.');
          const kits = cat.kits.filter((k) => has(k.name));
          return {
            note: 'A "drum_kit" channel without a piece plays the whole kit: use the piece\'s key as the note pitch. With a piece it plays only that sound for any note.',
            kits: kits.map((k) => ({ name: k.name, program: k.program, ...(q ? { pieces: k.pieces } : { pieceCount: k.pieces.length }) })),
          };
        }
        case 'synth_presets': {
          const saved = app.presets?.entries.filter((p) => p.user) ?? [];
          const matches = [...saved, ...allEnginePresets()].filter((p) =>
            (!a.source || (a.source === 'saved') === !!p.user) && (has(p.name) || has(p.category) || has(p.type)));
          return {
            note: 'Use add_channel with type = engine and preset = name. update_channel preset switches an existing generator. Use save_preset to keep a new patch.',
            total: matches.length,
            presets: matches.slice(0, a.limit).map((p) => ({ engine: p.type, category: p.category, name: p.name, params: p.params, source: p.user ? 'saved' : 'factory' })),
          };
        }
        case 'effect_presets': {
          const matches = effectPresetsFor(app, a.effect).filter((p) =>
            (!a.source || (a.source === 'saved') === !!p.user) && (has(p.name) || has(p.type) || has(EFFECT_DEFS[p.type].name)));
          return {
            note: 'Use set_effect with type and preset to load. Use save_effect_preset for a new local preset. Key inputs are preserved.',
            total: matches.length,
            presets: matches.slice(0, a.limit).map((p) => ({ type: p.type, name: p.name, params: p.params, source: p.user ? 'saved' : 'factory' })),
          };
        }
        case 'drum_voices':
          return { voices: DRUM_KIT.filter((d) => has(d.name)).map((d) => ({ name: d.name, voice: d.voice })), note: 'add_channel type "drum" with voice; pitch has no effect on pattern notes except tuning (use 60).' };
        case 'effects':
          return { slotsPerTrack: 10, effects: effectReference().filter((e) => has(e.type) || has(e.name)) };
        case 'channel_params':
          return Object.fromEntries(Object.keys(PARAM_META).map((t) => [t, paramReference(t)]));
        case 'automation_targets':
          return {
            formats: TARGET_FORMATS,
            mixerTracks: `0 (master) to ${MIXER_TRACKS - 1}`,
            channels: app.store.project.channels.map((c) => ({ id: c.id, name: c.name, type: c.type })),
            effectsInUse: app.store.project.mixer.flatMap((m, track) => m.fx.map((slot, k) => (slot ? { track, slot: k, type: slot.type } : null)).filter(Boolean)),
          };
        default:
          return fail(`Unknown catalog kind ${a.kind}`);
      }
    },
  },
];
