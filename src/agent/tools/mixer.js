import { COLOR, arr, bool, choice, int, maybe, num, obj, ref, str } from '../schema.js';
import { channelOf, checkParam, edit, fail, guardRecording, mixerTrackOf } from '../helpers.js';
import { mixerTrackInfo } from '../describe.js';
import { compareEffect, findEffectPreset } from '../../effectpresets.js';
import { bands, separateBand } from '../../audio/compression.js';
import { EFFECT_DEFS } from '../../audio/effects.js';
import { feedbackSources } from '../../audio/routing.js';
import { routeChannels } from '../../channelbatch.js';
import { moveInserts } from '../../mixerorder.js';
import { newSlot, routeInserts } from '../../mixerroutes.js';
import { dbToFader } from '../../util.js';
import { projectRevision } from '../revision.js';
import { MIXER_TRACKS } from '../../state.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const TRACK = int('Mixer track, 0 for master or a positive insert number', { minimum: 0, maximum: MIXER_TRACKS - 1 });
const INSERT = int('Mixer insert number', { minimum: 1, maximum: MIXER_TRACKS - 1 });
const REVISION = str('Only apply to this project revision. For a batch put expectedRevision on apply_edits instead.');
function checkRevision(store, a) {
  if (a.expectedRevision != null && a.expectedRevision !== projectRevision(store)) fail('The project changed. Read the current mixer before retrying.');
}
const SLOTS = 10;
const db = num('Gain in dB, -96 to +6, instead of a 0–1 position', { minimum: -96, maximum: 6 });
const slotOf = (v) => (Number.isInteger(v) && v >= 0 && v < SLOTS ? v : fail(`Effect slot must be 0-${SLOTS - 1}`));

const EFFECT_PARAMS = obj({}, [], 'Effect parameters as { key: value }; keys and ranges: list_catalog kind "effects"');
EFFECT_PARAMS.additionalProperties = true;

export const tools = [
  {
    name: 'get_mixer_track',
    title: 'Get mixer track',
    description: 'Details of one mixer track: levels, mute/solo, effect chain with parameters, sends, receives, and the channels and playlist tracks routed to it. (get_project lists every track in use.)',
    inputSchema: obj({ track: TRACK }, ['track']),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Get mixer track' },
    run(a, app) { mixerTrackOf(app.store, a.track); return { ...mixerTrackInfo(app.store, a.track), revision: projectRevision(app.store) }; },
  },
  {
    name: 'update_mixer_track',
    title: 'Update mixer track',
    description: 'Set a mixer track\'s name, fader (0-1, where 0.8 = 0 dB and 1 = +6 dB), pan (-1..1), mute, solo, colour, group (1-8: grouped tracks move together in the mixer; 0 = none), or whether it feeds the master (toMaster: false for an insert that should only reach the master through a send to a bus). Only the fields you pass change.',
    inputSchema: obj({
      track: TRACK,
      name: str('Track name'),
      vol: num('Fader 0-1 (0.8 = 0 dB)', { minimum: 0, maximum: 1 }),
      volDb: db,
      bypass: bool('Bypass the whole chain without changing individual effect switches'),
      pan: num('Pan -1..1', { minimum: -1, maximum: 1 }),
      mute: bool('Mute'),
      solo: bool('Solo'),
      color: maybe(COLOR),
      toMaster: bool('Route this insert to the master (default true)'),
      group: int('Mixer group 1-8 (faders, mute and solo of grouped tracks move together in the UI); 0 = no group', { minimum: 0, maximum: 8 }),
    }, ['track']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update mixer track' },
    run(a, app) {
      const { store } = app;
      const m = mixerTrackOf(store, a.track);
      if (a.vol !== undefined && a.volDb !== undefined) fail('Choose vol or volDb, not both.');
      if (a.track === 0 && a.solo) fail('Choose an insert to solo. The master receives all audible inserts.');
      edit(store, () => {
        if (a.name !== undefined) m.name = a.name.trim() || m.name;
        if (a.vol !== undefined) m.vol = a.vol;
        if (a.volDb !== undefined) m.vol = dbToFader(a.volDb);
        if (a.bypass !== undefined) { if (a.bypass) m.bypass = true; else delete m.bypass; }
        if (a.pan !== undefined) m.pan = a.pan;
        if (a.mute !== undefined) m.mute = a.mute;
        if (a.solo !== undefined) m.solo = a.solo;
        if (a.color !== undefined) m.color = a.color;
        if (a.toMaster !== undefined && a.track > 0) { if (a.toMaster) delete m.master; else m.master = false; }
        if (a.group !== undefined) { if (a.track === 0 && a.group) fail('The master cannot be grouped'); if (a.group) m.group = a.group; else delete m.group; }
        store.emit('mixer');
        store.emit('mixerSelection');
      });
      return mixerTrackInfo(store, a.track);
    },
  },
  {
    name: 'move_mixer_track',
    title: 'Move mixer insert',
    description: 'Move an insert to another position and shift intervening tracks. Sources, sends, sidechains, automation and MIDI links follow their tracks. Returns the changed track numbers. Preview with apply_edits dryRun.',
    inputSchema: obj({ from: INSERT, to: INSERT, expectedRevision: REVISION }, ['from', 'to']),
    annotations: { ...WRITE, title: 'Move mixer insert' },
    run(a, app) {
      guardRecording(app);
      checkRevision(app.store, a);
      const dest = moveInserts(app.store, [a.from], a.to - a.from);
      const moved = dest.flatMap((to, from) => from === to ? [] : [{ from, to }]);
      return { moved, track: a.to, name: app.store.project.mixer[a.to].name };
    },
  },
  {
    name: 'route_channels',
    title: 'Route rack channels',
    description: 'Assign channels in rack order to one mixer track, consecutive inserts, or the first available free inserts. Leaves separate pad outputs and existing mixer settings intact. Preview with apply_edits dryRun.',
    inputSchema: obj({
      channels: arr(ref('Channel name or id'), 'Distinct rack channels', { minItems: 1, maxItems: 4096 }),
      mode: choice(['together', 'consecutive', 'free'], 'One track, starting at a given insert, or one unused insert per channel'),
      track: TRACK, expectedRevision: REVISION,
    }, ['channels', 'mode']),
    annotations: { ...WRITE, title: 'Route rack channels' },
    run(a, app) {
      checkRevision(app.store, a);
      const ids = a.channels.map((ch) => channelOf(app.store, ch).id);
      return { routes: routeChannels(app.store, ids, a.mode, a.track) };
    },
  },
  {
    name: 'route_mixer_tracks',
    title: 'Route mixer tracks',
    description: 'Connect one or more inserts to a destination. add keeps current outputs. only removes other outputs and their links. remove disconnects just this destination. sidechain adds or enables a keyed compressor per source at the destination without changing audible sends. Preview with apply_edits dryRun.',
    inputSchema: obj({
      from: arr(INSERT, 'Distinct source inserts', { minItems: 1, maxItems: MIXER_TRACKS - 1 }),
      to: TRACK, action: choice(['add', 'only', 'remove', 'sidechain'], 'Routing operation'),
      expectedRevision: REVISION,
    }, ['from', 'to', 'action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Route mixer tracks' },
    run(a, app) {
      checkRevision(app.store, a);
      return routeInserts(app, a.from, a.to, a.action);
    },
  },
  {
    name: 'save_effect_preset',
    title: 'Save effect preset',
    description: 'Save the active settings of a mixer effect to a new local Browser preset. Leaves out the key input, slot blend, bypass and A/B comparison. Persists across projects outside Undo. Never overwrites.',
    inputSchema: obj({
      track: TRACK, slot: int('Source effect slot 0-9', { minimum: 0, maximum: SLOTS - 1 }),
      name: str('New preset name, unique within this effect type', { minLength: 1, maxLength: 80 }),
      expectedRevision: REVISION,
    }, ['track', 'slot', 'name']),
    annotations: { ...WRITE, title: 'Save effect preset' },
    run(a, app) {
      if (!app.effectPresets?.save) fail('The effect preset library is unavailable.');
      checkRevision(app.store, a);
      const slot = mixerTrackOf(app.store, a.track).fx[a.slot] ?? fail('Choose a slot containing an effect.');
      try {
        const { type, name, params } = app.effectPresets.save(slot, a.name);
        return { type, name, params };
      } catch (err) { fail(err.message); }
    },
  },
  {
    name: 'set_effect',
    title: 'Set effect',
    description: 'Add, change or remove a mixer effect. Slots 0–9 run in order. With type and no slot use the first free slot. Omit type to edit an existing slot. Changing type or setting it to null removes its automation and MIDI links. Switch A/B first, then load a preset, then apply params. For delay set sync to a note division or "free" to use time in ms. See list_catalog kinds "effects" and "effect_presets".',
    inputSchema: obj({
      track: TRACK,
      slot: int('Effect slot 0-9', { minimum: 0, maximum: SLOTS - 1 }),
      type: { type: ['string', 'null'], enum: [...Object.keys(EFFECT_DEFS), null], description: 'Effect type, or null to remove the effect in the slot' },
      compare: choice(['A', 'B', 'copy'], 'Recall A or B. First switch copies the active settings. Use copy alone to overwrite the inactive bank with the active settings.'),
      preset: str('Load a name from list_catalog effect_presets. Preserves key input, slot blend and bypass.', { minLength: 1, maxLength: 80 }),
      params: EFFECT_PARAMS,
      expectedRevision: REVISION,
      on: bool('false bypasses the effect'),
      wet: num('Slot blend from 0 (unaltered input) to 1 (effect output, default). Separate from params.mix.', { minimum: 0, maximum: 1 }),
    }, ['track']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Set effect' },
    run(a, app) {
      const { store, engine } = app;
      checkRevision(store, a);
      const m = mixerTrackOf(store, a.track);
      let slot = a.slot;
      if (slot === undefined) {
        if (a.type == null) fail('Say which slot (0-9)');
        slot = m.fx.findIndex((s) => !s);
        if (slot < 0) fail('All 10 effect slots on this track are in use');
      }
      slotOf(slot);
      if (a.type === null && (a.on !== undefined || a.wet !== undefined || a.params || a.compare || a.preset)) fail('Remove an effect or update it in a separate call.');
      if (a.compare === 'copy' && (a.params || a.preset || a.type !== undefined || a.wet !== undefined || a.on !== undefined)) fail('Copy the active bank separately from other effect edits.');
      const type = a.type ?? m.fx[slot]?.type;
      if (a.type === undefined && !type) fail(`Slot ${slot} is empty — pass type to add an effect`);
      const preset = a.preset && (findEffectPreset(app, type, a.preset) ?? fail('Unknown preset for this effect. See list_catalog effect_presets.'));
      const blocked = a.params?.source != null ? feedbackSources(store.project.mixer, a.track) : null;
      edit(store, () => {
        if (a.type === null) {
          store.replaceEffect(a.track, slot, null);
        } else {
          if (a.type !== undefined && m.fx[slot]?.type !== a.type) store.replaceEffect(a.track, slot, newSlot(store, a.track, a.type, a.params?.source));
          const fx = m.fx[slot];
          if (a.compare) compareEffect(fx, a.compare);
          if (preset) Object.assign(fx.params, preset.params);
          const meta = EFFECT_DEFS[fx.type].params;
          const patch = Object.fromEntries(Object.entries(a.params || {}).map(([k, v]) => [k, checkParam(meta, k, v, EFFECT_DEFS[fx.type].name)]));
          if (fx.type === 'multiband') {
            for (const band of bands) {
              const link = band + 'Linked';
              if (fx.params[link] && patch[link] === false) Object.assign(fx.params, separateBand({ ...fx.params, ...patch }, band));
            }
          }
          Object.assign(fx.params, patch);
          if (blocked?.has(fx.params.source)) fail('That key input would create a feedback loop.');
          if (a.on !== undefined) fx.on = a.on;
          if (a.wet !== undefined) fx.wet = a.wet;
        }
        engine.syncFx(a.track);
        store.emit('mixer');
        store.emit('mixerSelection');
      });
      return mixerTrackInfo(store, a.track);
    },
  },
  {
    name: 'move_effect',
    title: 'Move effect',
    description: 'Swap an effect with its neighbour in the chain (earlier = processed first). Automation and MIDI links follow the effect.',
    inputSchema: obj({ track: TRACK, slot: int('Effect slot 0-9', { minimum: 0, maximum: SLOTS - 1 }), direction: choice(['up', 'down'], 'up = towards slot 0') }, ['track', 'slot', 'direction']),
    annotations: { ...WRITE, title: 'Move effect' },
    run(a, app) {
      const { store, engine } = app;
      mixerTrackOf(store, a.track);
      const k = a.slot;
      const j = k + (a.direction === 'up' ? -1 : 1);
      if (j < 0 || j >= SLOTS) fail(`Slot ${k} cannot move ${a.direction}`);
      edit(store, () => {
        store.swapEffectSlots(a.track, k, j);
        engine.resetFx(a.track);
        store.emit('mixer');
        store.emit('mixerSelection');
      });
      return mixerTrackInfo(store, a.track);
    },
  },
  {
    name: 'set_send',
    title: 'Set send',
    description: 'Route part of a mixer track\'s signal to another track (aux / bus send), after its fader. Use level 0-1 (0.8 = 0 dB) or levelDb. A null level removes the send, its automation and controller links. Sends that would create a feedback loop are refused. Each insert feeds the master unless toMaster is false.',
    inputSchema: obj({
      from: int('Source mixer track', { minimum: 1, maximum: MIXER_TRACKS - 1 }),
      to: int('Destination mixer track', { minimum: 1, maximum: MIXER_TRACKS - 1 }),
      level: { type: ['number', 'null'], minimum: 0, maximum: 1, description: 'Send level 0-1, or null to remove' },
      levelDb: db,
    }, ['from', 'to']),
    annotations: { ...WRITE, idempotentHint: true, destructiveHint: true, title: 'Set send' },
    run(a, app) {
      const { store } = app;
      if ((a.level === undefined) === (a.levelDb === undefined)) fail('Choose one of level and levelDb.');
      mixerTrackOf(store, a.from);
      mixerTrackOf(store, a.to);
      if (a.level !== null && store.wouldCycle(a.from, a.to)) fail(`A send from ${a.from} to ${a.to} would create a feedback loop`);
      edit(store, () => {
        store.setSend(a.from, a.to, a.levelDb == null ? a.level : dbToFader(a.levelDb));
        store.emit('mixer');
        store.emit('mixerSelection');
      });
      return mixerTrackInfo(store, a.from);
    },
  },
  {
    name: 'reset_mixer',
    title: 'Reset mixer',
    description: 'Reset every mixer track to its defaults: faders, pans, mute/solo, groups, master output, effects (including their control links and automation) and sends. Channel routing and names are kept.',
    inputSchema: obj({}),
    annotations: { ...WRITE, destructiveHint: true, idempotentHint: true, title: 'Reset mixer' },
    run(_, app) {
      app.actions.resetMixer();
      return { reset: true };
    },
  },
];
