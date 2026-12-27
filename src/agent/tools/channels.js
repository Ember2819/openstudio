import { COLOR, PITCH, bool, choice, int, num, obj, ref, str, arr } from '../schema.js';
import { channelOf, checkParam, edit, fail, noteName, parsePitch, pickByName, round } from '../helpers.js';
import { watchProject } from '../../projectio.js';
import { assignSlices, sampleOnsets, equalSlices } from '../../audio/slicing.js';
import { fillZoneRanges, validZones, zoneReader } from '../../audio/zones.js';
import { channelInfo } from '../describe.js';
import { DRUM_KIT, PARAM_META, ENGINE_PRESETS, ENGINES, DRUM_VOICES, defaultParams } from '../../audio/instruments.js';
import { ROLES } from '../music/styles.js';
import { decodeImport, sampleTitle } from '../../samples.js';
import { presetsFor } from '../../presets.js';
import { projectRevision } from '../revision.js';
import { routeChannels } from '../../channelbatch.js';
import { MIXER_TRACKS } from '../../state.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const catalogOf = (app) => app.actions.catalog() ?? fail('The instrument bank is still loading (or missing — run "npm run assets"). Try again in a moment.');

function mixerIndex(v) {
  if (!Number.isInteger(v) || v < 0 || v >= MIXER_TRACKS) fail(`mixer must be 0 (master) to ${MIXER_TRACKS - 1}`);
  return v;
}

function checkProject(app, project) {
  app.signal?.throwIfAborted();
  if (app.store.project !== project) fail('The project changed during the sample operation. Read the project and try again.');
}

async function readSample(app, path, project) {
  const data = await app.files.read(path);
  const name = path.split(/[\\/]/).pop();
  let sample;
  try { sample = await decodeImport(app.engine, { name, data }); }
  catch (err) { fail(err.message); }
  checkProject(app, project);
  return sample;
}

async function importSample(app, path) {
  const { store } = app;
  const { name, data, buffer } = await readSample(app, path, store.project);
  return edit(store, () => {
    const id = store.addSample(name, data, buffer);
    store.emit('sampleReady', id);
    return { id, name, seconds: round(buffer.duration, 3), frames: buffer.length, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
  });
}

/** Resolve a melodic General MIDI sound from a name or bank/program. */
function resolveInstrument(app, { instrument, bank, program }) {
  const all = catalogOf(app).families.flatMap((f) => f.presets);
  if (instrument !== undefined) return pickByName(all, instrument, 'instrument');
  if (program !== undefined) {
    return all.find((p) => p.bank === (bank ?? 0) && p.program === program) ?? fail(`No instrument at bank ${bank ?? 0}, program ${program} — see list_catalog`);
  }
  return fail('Say which instrument: instrument (a name) or program (0-127, with optional bank)');
}

function resolveKit(app, kit) {
  const kits = catalogOf(app).kits;
  return typeof kit === 'number' ? (kits.find((k) => k.program === kit) ?? fail(`No drum kit with program ${kit}`)) : pickByName(kits, kit, 'drum kit');
}

function resolvePiece(kit, piece) {
  if (typeof piece === 'number') return kit.pieces.find((p) => p.key === piece) ?? fail(`${kit.name} has no piece on key ${piece}`);
  return pickByName(kit.pieces, piece, 'drum piece');
}

function applyParams(ch, params) {
  const meta = PARAM_META[ch.type] || [];
  for (const [key, value] of Object.entries(params)) ch.params[key] = checkParam(meta, key, value, `${ch.type} channels`);
  if (ch.type === 'sampler') {
    if (ch.params.start >= ch.params.end) fail('Set sample start before end.');
    if (ch.params.loopStart >= ch.params.loopEnd) fail('Set loopStart before loopEnd.');
  }
}

function touched(store, ch) {
  store.emit('channelParams', ch.id);
  store.emit('channels');
  store.emit('mixer');
}

const PARAMS = obj({}, [], 'Instrument parameters as { key: value }. Keys and ranges per channel type: list_catalog kind "channel_params".');
PARAMS.additionalProperties = true;

export const tools = [
  {
    name: 'add_channel',
    title: 'Add channel',
    description: 'Add an instrument channel to the rack (like ADD → One more channel). type "instrument": a General MIDI sound (give instrument name, or program/bank). "drum_kit": a SoundFont drum kit (kit name or program), optionally one piece (name or key) to make a single-drum channel. Built-in generators, each with presets (list_catalog synth_presets): "synth" (subtractive: basses, leads, pads, stabs), "fm" (electric pianos, bells, mallets, bass), "organ" (drawbar organ), "pluck" (guitar, harp, koto, banjo, bass strings), "sfx" (risers, impacts, sweeps, textures). "drum": a synthesized drum voice (list_catalog drum_voices). "pads": two banks of 16 configurable drum pads. Use get_pads and set_pads for layers and routing. "sampler": plays a sample (a sample id from import_sample, or a file path). Returns the new channel; its id is used everywhere else. The new channel becomes selected. To get a whole set of instruments for a style at once use setup_song.',
    inputSchema: obj({
      type: choice(['instrument', 'drum_kit', 'synth', 'fm', 'organ', 'pluck', 'sfx', 'wavetable', 'drum', 'sampler', 'pads'], 'Kind of channel'),
      emptyPads: bool('pads only: start with both banks empty instead of loading the starter kit'),
      name: str('Channel name (defaults to the instrument / piece / preset name)'),
      instrument: str('instrument: General MIDI sound name, e.g. "Grand Piano" (see list_catalog)'),
      bank: int('instrument: SoundFont bank (default 0)', { minimum: 0, maximum: 127 }),
      program: int('instrument: program number 0-127', { minimum: 0, maximum: 127 }),
      kit: { type: ['string', 'integer'], description: 'drum_kit: kit name or program number' },
      piece: { type: ['string', 'integer'], description: 'drum_kit: piece name or key; omit for the full kit on one channel' },
      preset: str('synth / fm / organ / pluck / sfx / wavetable: preset name, e.g. "Saw Bass", "FM E-Piano", "Jazz Organ", "Nylon Guitar", "Riser" (see list_catalog synth_presets)'),
      voice: choice(DRUM_VOICES, 'drum: built-in drum voice'),
      role: choice(ROLES, 'What the channel is for (kick, bass, chords, pad, arp, lead, fx …); compose, build_song and auto_mix use it. Default: guessed.'),
      sample: int('sampler: sample id from import_sample'),
      path: str('sampler: absolute path of an audio file to import and use'),
      params: PARAMS,
      mixer: int('Mixer track to route to (default 0 = master)', { minimum: 0, maximum: MIXER_TRACKS - 1 }),
      vol: num('Channel volume 0-1 (default 0.78)', { minimum: 0, maximum: 1 }),
      pan: num('Pan -1..1', { minimum: -1, maximum: 1 }),
      color: COLOR,
    }, ['type']),
    annotations: { ...WRITE, title: 'Add channel' },
    async run(a, app) {
      const { store } = app;
      let spec, imported;
      if (a.emptyPads != null && a.type !== 'pads') fail('emptyPads is for type "pads".');
      switch (a.type) {
        case 'instrument': {
          const p = resolveInstrument(app, a);
          spec = { name: p.name.replace(/ \(variation \d+\)$/, ''), type: 'sf', bank: p.bank, program: p.program };
          break;
        }
        case 'pads':
          spec = { name: 'Drum pads', type: 'pads', emptyPads: a.emptyPads };
          break;
        case 'drum_kit': {
          if (a.kit === undefined) fail('drum_kit needs kit (a name or program number)');
          const kit = resolveKit(app, a.kit);
          spec = a.piece === undefined
            ? { name: kit.name, type: 'sf', bank: 128, program: kit.program, rootPitch: 36 }
            : (() => { const pc = resolvePiece(kit, a.piece); return { name: pc.name, type: 'sf', bank: 128, program: kit.program, fixedKey: pc.key }; })();
          break;
        }
        case 'synth': case 'fm': case 'organ': case 'pluck': case 'sfx': case 'wavetable': {
          const list = presetsFor(app, a.type);
          const preset = a.preset === undefined ? (a.type === 'synth' ? ENGINE_PRESETS.synth.Leads[0] : null) : pickByName(list, a.preset, `${a.type} preset`);
          spec = { name: preset?.name ?? ENGINES[a.type].label, type: a.type, preset: preset?.params ?? null };
          break;
        }
        case 'drum': {
          const d = DRUM_KIT.find((x) => x.voice === a.voice) ?? fail('drum needs voice: ' + DRUM_KIT.map((x) => x.voice).join(', '));
          spec = { name: d.name, type: 'drum', voice: d.voice };
          break;
        }
        case 'sampler': {
          if (a.path) imported = await readSample(app, a.path, store.project);
          const sample = imported ?? store.samples.get(a.sample);
          if (!sample) fail('sampler needs sample (an id from import_sample) or path (an audio file)');
          spec = { name: sampleTitle(sample.name), type: 'sampler', sampleId: a.sample };
          break;
        }
        default:
          return fail(`Unknown channel type ${a.type}`);
      }
      if (a.name) spec.name = a.name;
      if (a.mixer !== undefined) spec.mixer = mixerIndex(a.mixer);
      if (a.color) spec.color = a.color;
      return edit(store, () => {
        if (imported) spec.sampleId = store.addSample(imported.name, imported.data, imported.buffer);
        const ch = store.addChannel(spec);
        if (a.role) ch.role = a.role;
        if (a.vol !== undefined) ch.vol = a.vol;
        if (a.pan !== undefined) ch.pan = a.pan;
        if (a.params) applyParams(ch, a.params);
        touched(store, ch);
        return channelInfo(app, ch);
      });
    },
  },
  {
    name: 'save_preset',
    title: 'Save instrument preset',
    description: 'Create a named patch in the local Browser from a synth, fm, organ, wavetable, pluck or sfx channel. Saves generator parameters only. It persists across projects outside Undo. Never overwrites. Use list_catalog kind synth_presets with source saved to find it.',
    inputSchema: obj({
      channel: ref('Source channel'),
      name: str('New preset name, unique within its generator', { minLength: 1, maxLength: 80 }),
      expectedRevision: str('Require the unchanged revision returned by get_project'),
    }, ['channel', 'name']),
    annotations: { ...WRITE, title: 'Save instrument preset' },
    run(a, app) {
      if (!app.presets?.save) fail('The preset library is unavailable.');
      if (a.expectedRevision != null && a.expectedRevision !== projectRevision(app.store)) fail('Project revision mismatch. Check the channel and try again.');
      const source = channelOf(app.store, a.channel);
      try {
        const { type, name, params } = app.presets.save(source, a.name);
        return { engine: type, name, params };
      } catch (err) { fail(err.message); }
    },
  },
  {
    name: 'update_channel',
    title: 'Update channel',
    description: 'Change a channel: name, volume, pan, mute, solo, colour, mixer routing, instrument parameters (params), and for instrument channels the sound itself (instrument/program/bank) or for drum_kit channels the kit/piece. Only the fields you pass change.',
    inputSchema: obj({
      channel: ref('Channel'),
      name: str('New name'),
      vol: num('Volume 0-1 (default 0.78)', { minimum: 0, maximum: 1 }),
      pan: num('Pan -1..1', { minimum: -1, maximum: 1 }),
      mute: bool('Mute'),
      solo: bool('Solo'),
      color: COLOR,
      mixer: int('Mixer track to route to', { minimum: 0, maximum: MIXER_TRACKS - 1 }),
      params: PARAMS,
      role: choice(ROLES, 'What the channel is for (kick, bass, chords, pad, arp, lead, fx …)'),
      preset: str('synth / fm / organ / pluck / sfx / wavetable channels: load this preset (replaces all parameters); see list_catalog synth_presets'),
      instrument: str('instrument channels: new General MIDI sound name'),
      bank: int('instrument channels: bank', { minimum: 0, maximum: 127 }),
      program: int('instrument channels: program', { minimum: 0, maximum: 127 }),
      kit: { type: ['string', 'integer'], description: 'drum_kit channels: switch to this kit (name or program)' },
      piece: { type: ['string', 'integer'], description: 'drum_kit channels: switch to this piece (name or key)' },
    }, ['channel']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update channel' },
    run(a, app) {
      const { store } = app;
      const ch = channelOf(store, a.channel);
      return edit(store, () => {
        if (a.name !== undefined) ch.name = a.name.trim() || ch.name;
        if (a.vol !== undefined) ch.vol = a.vol;
        if (a.pan !== undefined) ch.pan = a.pan;
        if (a.mute !== undefined) ch.mute = a.mute;
        if (a.solo !== undefined) ch.solo = a.solo;
        if (a.color) ch.color = a.color;
        if (a.mixer !== undefined) ch.mixer = mixerIndex(a.mixer);
        if (a.role) ch.role = a.role;
        if (a.preset !== undefined) {
          if (!ENGINE_PRESETS[ch.type]) fail('Only synth, fm, organ, pluck, sfx and wavetable channels have presets');
          const p = pickByName(presetsFor(app, ch.type), a.preset, `${ch.type} preset`);
          ch.params = { ...defaultParams(ch.type), ...p.params };
          if (a.name === undefined) ch.name = p.name;
        }
        if (a.params) applyParams(ch, a.params);
        const newSound = a.instrument !== undefined || a.program !== undefined || a.bank !== undefined;
        if (newSound || a.kit !== undefined || a.piece !== undefined) {
          if (ch.type !== 'sf') fail('Only instrument and drum_kit channels have a SoundFont sound to change');
          if (a.kit !== undefined || a.piece !== undefined) {
            if (ch.bank !== 128) fail('This channel is not a drum kit');
            const kit = a.kit !== undefined ? resolveKit(app, a.kit) : catalogOf(app).kits.find((k) => k.program === ch.program) ?? fail('Unknown kit');
            ch.program = kit.program;
            if (a.piece !== undefined) { const pc = resolvePiece(kit, a.piece); ch.fixedKey = pc.key; if (a.name === undefined) ch.name = pc.name; }
          } else {
            if (ch.bank === 128) fail('This is a drum kit channel: use kit / piece');
            const p = resolveInstrument(app, { instrument: a.instrument, bank: a.bank, program: a.program ?? (a.instrument === undefined ? ch.program : undefined) });
            ch.bank = p.bank;
            ch.program = p.program;
            if (a.name === undefined) ch.name = p.name.replace(/ \(variation \d+\)$/, '');
          }
        }
        touched(store, ch);
        return channelInfo(app, ch);
      });
    },
  },
  {
    name: 'manage_channel',
    title: 'Manage channel',
    description: 'Structural channel actions: "remove" (also deletes its notes, automation and MIDI links), "clone" (copies settings and notes), "move_up" / "move_down" in the rack, "select" (make it the active channel for the piano roll), "route_to_free_mixer" (give it its own mixer insert, like Ctrl+L in the rack).',
    inputSchema: obj({ channel: ref('Channel'), action: choice(['remove', 'clone', 'move_up', 'move_down', 'select', 'route_to_free_mixer'], 'What to do') }, ['channel', 'action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Manage channel' },
    run(a, app) {
      const { store } = app;
      const ch = channelOf(store, a.channel);
      return edit(store, () => {
        switch (a.action) {
          case 'remove': store.removeChannel(ch.id); return { removed: ch.id, channels: store.project.channels.map((c) => c.id) };
          case 'clone': return channelInfo(app, store.cloneChannel(ch.id));
          case 'move_up': case 'move_down':
            store.moveChannel(ch.id, a.action === 'move_up' ? -1 : 1);
            return { channels: store.project.channels.map((c) => c.id) };
          case 'select': store.selectChannel(ch.id); return { selected: ch.id };
          case 'route_to_free_mixer': {
            const [{ mixer }] = routeChannels(store, [ch.id], 'free', undefined, true);
            return { channel: ch.id, mixer };
          }
          default: return fail(`Unknown action ${a.action}`);
        }
      });
    },
  },
  {
    name: 'preview_note',
    title: 'Preview notes',
    description: 'Audition one or more notes on a channel through the speakers right now (like clicking a piano key). Does not change the project.',
    inputSchema: obj({
      channel: ref('Channel'),
      pitches: arr(PITCH, 'Notes to play together (default channel root)', { minItems: 1, maxItems: 16 }),
      velocity: num('0-1 (default 0.8)', { minimum: 0, maximum: 1 }),
      seconds: num('Length in seconds (default 0.6)', { minimum: 0.05, maximum: 10 }),
    }, ['channel']),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Preview notes' },
    run(a, app) {
      const ch = channelOf(app.store, a.channel);
      const pitches = (a.pitches ?? [ch.rootPitch ?? 60]).map(parsePitch);
      for (const p of pitches) app.engine.preview(ch, p, a.velocity ?? 0.8, a.seconds ?? 0.6);
      return { played: pitches, channel: ch.id };
    },
  },
  {
    name: 'slice_sample',
    title: 'Slice sample',
    description: 'Chop a sampler channel\'s sample into slices played from its root key up, like FL Studio\'s Slicex: "auto" cuts at the hits (sensitivity 0-1), "equal" into `count` parts, "set" uses your own `slices` (fractions 0-1, first 0), "clear" removes them. With toPattern the slices are written into the current pattern as notes that replay the loop in time (it then follows the project tempo).',
    inputSchema: obj({
      channel: ref('Sampler channel'),
      mode: choice(['auto', 'equal', 'set', 'clear'], 'How to slice'),
      root: { ...PITCH, description: 'First slice key, or root of the sample when clearing. By default the current root moves down only if the slices would exceed MIDI 127.' },
      sensitivity: num('auto: 0 (fewer slices) to 1 (more), default 0.5', { minimum: 0, maximum: 1 }),
      count: int('equal: number of slices', { minimum: 1, maximum: 128 }),
      slices: arr(num('', { minimum: 0, maximum: 1 }), 'set: slice starts as fractions of the sample'),
      toPattern: bool('Write the slices into the current pattern'),
      bars: int('With toPattern: force an exact loop length in bars. Omit to estimate from duration and tempo.', { minimum: 1, maximum: 256 }),
    }, ['channel', 'mode']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Slice sample' },
    async run(a, app) {
      const { store } = app;
      const ch = channelOf(store, a.channel);
      if (ch.type !== 'sampler' || ch.sampleId == null) fail('Only sampler channels with a sample can be sliced');
      const { project } = store;
      if (a.toPattern && a.mode === 'clear') fail('Clear removes the slices. Choose a slicing mode to write a pattern.');
      if (a.bars != null && !a.toPattern) fail('bars requires toPattern.');
      if (ch.zones?.length && a.mode !== 'clear') fail('This channel has sample zones. Clear them with set_zones before slicing.');
      const unchanged = watchProject(store, { selection: !!a.toPattern });
      const root = a.root == null ? undefined : parsePitch(a.root);
      let slices = null;
      if (a.mode === 'auto') {
        const buf = await app.engine.ensureSample(ch.sampleId);
        if (!buf?.getChannelData) fail('The sample could not be decoded');
        slices = sampleOnsets(buf, { reverse: ch.params.reverse, sensitivity: a.sensitivity ?? 0.5 });
      } else if (a.mode === 'equal') {
        slices = equalSlices(a.count ?? fail('equal needs count'));
      } else if (a.mode === 'set') {
        const list = [...(a.slices ?? fail('set needs slices'))].sort((x, y) => x - y);
        if (list[0] !== 0) list.unshift(0);
        if (list.some((x, i) => x >= 1 || (i && x <= list[i - 1]))) fail('slices must be distinct fractions below 1');
        slices = list;
      }
      if (a.toPattern && slices && a.bars == null && !store.samples.get(ch.sampleId)?.buffer) await app.engine.ensureSample(ch.sampleId);
      checkProject(app, project);
      if (store.channel(ch.id) !== ch) fail('The sampler was removed during decoding.');
      if (!unchanged()) fail('The sampler or its target changed during decoding. Check the project and retry.');
      let pattern;
      edit(store, () => {
        try { assignSlices(ch, slices, root); } catch (err) { fail(err.message); }
        if (a.toPattern && slices) {
          pattern = store.slicesToPattern(ch.id, a.bars);
          if (!pattern) fail('Could not write the slices into the pattern. Check the sample or provide bars.');
        }
        store.emit('channelParams', ch.id);
        store.emit('channels');
      });
      return { channel: ch.id, slices: ch.slices?.slice() ?? [], root: ch.rootPitch,
        keys: ch.slices ? `${noteName(ch.rootPitch ?? 60)} and up` : null,
        ...(pattern ? { pattern: pattern.id, notesWritten: pattern.notes[ch.id].length, patternBars: pattern.bars } : {}) };
    },
  },
  {
    name: 'set_zones',
    title: 'Set sampler zones',
    description: 'Make a sampler channel multi-sample (sampled pianos, strings, kits): each zone plays its own sample from its own root key over a key range, optionally only within a velocity range (layers). Unspecified keys and velocities use DirectWave filename tags (C5 = 60) and WAV instrument fields. Remaining roots use note names (C4 = 60, checked by pitch) or audio detection. Other key ranges meet halfway between roots. Replaces the zones; clear removes them.',
    inputSchema: obj({
      channel: ref('Sampler channel'),
      zones: arr(obj({
        sample: int('Sample id from import_sample'),
        path: str('…or an audio file to import'),
        root: PITCH,
        lo: PITCH,
        hi: PITCH,
        velocityMin: num('Lowest velocity 0-1 this zone plays', { minimum: 0, maximum: 1 }),
        velocityMax: num('Highest velocity 0-1', { minimum: 0, maximum: 1 }),
      }), 'The zones'),
      useMetadata: bool('Read key and velocity tags and WAV instrument fields (default true). Explicit zone values always win.'),
      clear: bool('Remove the zones (back to one sample)'),
    }, ['channel']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Set sampler zones' },
    async run(a, app) {
      const { store } = app;
      const ch = channelOf(store, a.channel);
      if (ch.type !== 'sampler') fail('Zones are for sampler channels');
      const { project } = store;
      const unchanged = watchProject(store);
      const imports = new Map();
      let zones = null;
      if (!a.clear) {
        if (!a.zones?.length) fail('Give zones, or clear');
        zones = [];
        const read = zoneReader({ metadata: a.useMetadata !== false });
        for (const [i, z] of a.zones.entries()) {
          if (z.path && !imports.has(z.path)) imports.set(z.path, await readSample(app, z.path, project));
          const sample = z.path ? imports.get(z.path) : store.samples.get(z.sample);
          if (!sample) fail(`zones[${i}] needs sample (an id from import_sample) or path`);
          const root = z.root === undefined ? null : parsePitch(z.root);
          const mapping = await read(sample, () => app.engine.ensureSample(z.sample), root);
          checkProject(app, project);
          const zone = { sampleId: z.path ? 0 : z.sample, ...mapping };
          if (z.lo !== undefined) zone.lo = parsePitch(z.lo);
          if (z.hi !== undefined) zone.hi = parsePitch(z.hi);
          if (z.velocityMin !== undefined) zone.vlo = z.velocityMin;
          if (z.velocityMax !== undefined) zone.vhi = z.velocityMax;
          zones.push(zone);
        }
        zones = fillZoneRanges(zones);
        if (!validZones(zones)) fail('Each zone needs lo <= hi, keys 0-127 and velocities 0-1');
      }
      checkProject(app, project);
      if (store.channel(ch.id) !== ch) fail('The sampler was removed during decoding.');
      if (!unchanged()) fail('The project changed while preparing the sample zones. Check it and retry.');
      edit(store, () => {
        if (zones) {
          const ids = new Map();
          for (const [path, file] of imports) ids.set(path, store.addSample(file.name, file.data, file.buffer));
          zones.forEach((z, i) => { if (a.zones[i].path) z.sampleId = ids.get(a.zones[i].path); });
          ch.zones = zones;
          ch.sampleId = zones[0].sampleId;
          assignSlices(ch, null);
        } else delete ch.zones;
        store.emit('channelParams', ch.id);
        store.emit('channels');
      });
      return { channel: ch.id, zones: (ch.zones ?? []).map((z) => ({ sample: z.sampleId, root: noteName(z.root), keys: `${noteName(z.lo)}-${noteName(z.hi)}`, ...(z.vlo != null || z.vhi != null ? { velocity: [z.vlo ?? 0, z.vhi ?? 1] } : {}) })) };
    },
  },
  {
    name: 'import_sample',
    title: 'Import sample',
    description: 'Load an audio file (wav, mp3, ogg, flac, aac, m4a) into the project\'s sample library. Returns its id and length; use it with add_channel (sampler) or add_clips (audio clips).',
    inputSchema: obj({ path: str('Absolute path of the audio file') }, ['path']),
    annotations: { ...WRITE, title: 'Import sample' },
    run: (a, app) => importSample(app, a.path),
  },
];
