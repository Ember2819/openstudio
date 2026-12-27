// Read-only views of the project for agents: compact, named, and without the empty mixer/playlist tracks.
import { comparison } from '../effectpresets.js';
import { delayMs } from '../audio/delay.js';
import { mixerSources } from '../mixersources.js';
import { padName, padNumber } from '../audio/pads.js';
import { matchingPreset, presetsFor } from '../presets.js';
import { PARAM_META, ENGINES } from '../audio/instruments.js';
import { automationName } from '../automation.js';
import { noteName, faderToGain } from '../util.js';
import { MIXER_TRACKS } from '../state.js';
import { round } from './helpers.js';
import { projectRevision } from './revision.js';
import { roleOf } from './music/roles.js';

export function channelInfo(app, ch) {
  const cat = app.actions.catalog?.();
  const out = { id: ch.id, name: ch.name, type: ch.type, role: roleOf(ch), vol: round(ch.vol), pan: round(ch.pan), mute: ch.mute, solo: ch.solo, mixer: ch.mixer, color: ch.color };
  if (Object.hasOwn(ENGINES, ch.type)) {
    const preset = matchingPreset(ch, presetsFor(app, ch.type));
    if (preset) out.preset = preset.name;
  }
  if (ch.type === 'drum') out.voice = ch.voice;
  if (ch.type === 'sf') {
    out.bank = ch.bank;
    out.program = ch.program;
    if (ch.fixedKey != null) out.fixedKey = ch.fixedKey;
    out.rootPitch = ch.rootPitch;
    const name = ch.bank === 128
      ? cat?.kits.find((k) => k.program === ch.program)?.name
      : cat?.families.flatMap((f) => f.presets).find((p) => p.bank === ch.bank && p.program === ch.program)?.name;
    if (name) out.instrument = name;
  }
  if (ch.type === 'pads') {
    out.rootPitch = ch.rootPitch;
    out.pads = ch.pads.flatMap((pad, i) => pad.layers.length ? [{
      pad: padNumber(i), key: pad.key, name: padName(app.store, pad), layers: pad.layers.length,
      mixer: pad.mixer ?? ch.mixer, mute: pad.mute, solo: pad.solo,
    }] : []);
  }
  if (ch.type === 'sampler') {
    out.sampleId = ch.sampleId;
    out.rootPitch = ch.rootPitch;
    if (ch.slices) out.slices = ch.slices.slice();
    if (ch.zones) out.zones = ch.zones.map((z) => ({ sample: z.sampleId, root: z.root, lo: z.lo, hi: z.hi, ...(z.vlo != null ? { velocityMin: z.vlo } : {}), ...(z.vhi != null ? { velocityMax: z.vhi } : {}) }));
  }
  out.params = ch.params;
  return out;
}

export function patternInfo(store, pat) {
  const notes = {};
  for (const [id, list] of Object.entries(pat.notes)) if (list.length) notes[id] = list.length;
  const steps = store.patternSteps(pat);
  return { id: pat.id, name: pat.name, color: pat.color, bars: pat.bars, steps, notesPerChannel: notes };
}

export function clipInfo(c) {
  const out = { id: c.id, type: c.type, track: c.track, start: c.start, length: c.len, offset: c.offset || 0, mute: !!c.mute };
  if (c.group != null) out.group = c.group;
  if (c.type === 'pattern') out.pattern = c.pat;
  else if (c.type === 'audio') {
    out.sample = c.sampleId;
    if (c.takeGroup != null) out.take = { group: c.takeGroup, pass: c.takePass };
    out.gain = c.gain ?? 1;
    if (c.mixer != null) out.mixer = c.mixer;
    if (c.pan) out.pan = c.pan;
    if (c.manualFades) out.manualFades = true;
    for (const k of ['fadeIn', 'fadeOut']) {
      if (!c[k]) continue;
      out[k] = c[k];
      for (const suffix of ['Curve', 'Tension', 'Range']) if (c[k + suffix] != null) out[k + suffix] = c[k + suffix];
    }
    if (c.reverse) out.reverse = true;
    if (c.stretch) out.stretch = c.stretch;
    if (c.pitch) out.pitch = c.pitch;
  } else out.automation = c.autoId;
  return out;
}

export function automationInfo(store, a, withPoints = false) {
  return { id: a.id, name: automationName(store, a), target: a.target, length: a.len, ...(withPoints ? { points: a.points } : { pointCount: a.points.length }) };
}

const volumeDb = (v) => v > 0 ? round(20 * Math.log10(faderToGain(v)), 2) : null;

export function mixerTrackInfo(store, i, inputs = mixerSources(store.project)) {
  const m = store.project.mixer[i];
  const out = { track: i, name: m.name, vol: round(m.vol), pan: round(m.pan), mute: m.mute, solo: m.solo, color: m.color };
  out.volDb = volumeDb(m.vol);
  out.bypass = !!m.bypass;
  if (i > 0) out.toMaster = m.master !== false;
  if (m.group) out.group = m.group;
  out.effects = m.fx.flatMap((slot, k) => slot ? [{
    slot: k, type: slot.type, on: slot.on, wet: slot.wet ?? 1, params: slot.params,
    ...(slot.compare ? { comparison: comparison(slot) } : {}),
    ...(slot.type === 'delay' ? { delayMsAtProjectTempo: round(delayMs(slot.params, store.project.bpm)) } : {}),
  }] : []);
  out.sends = Object.entries(m.sends).map(([to, level]) => ({ to: Number(to), level: round(level), levelDb: volumeDb(level) }));
  const src = inputs[i];
  out.receives = src.receives.map((from) => ({ from, level: round(store.project.mixer[from].sends[i]) }));
  if (src.keys.length) out.keyInputs = src.keys;
  out.playlistTracks = src.lanes;
  out.channels = src.channels.map((ch) => ch.id);
  const pads = src.pads.map(({ channel, index }) => ({ channel: channel.id, pad: padNumber(index) }));
  if (pads.length) out.pads = pads;
  return out;
}

export function transportInfo(app) {
  const t = app.transport;
  const pos = t.position();
  const bst = t.formatBst(pos);
  return {
    playing: t.playing, state: t.state, armed: t.recording, waitForInput: t.waitForInput,
    countInBars: t.waitForInput ? 0 : t.countIn, countdownBeats: t.countdown,
    punch: t.punch, punchRange: t.punchRange, punching: t.punching,
    positionSteps: round(pos), position: `${bst.bar}:${bst.beat}:${String(bst.tick).padStart(2, '0')}`,
    seconds: round(t.secondsAt(pos), 2), mode: t.mode, loopEnabled: t.loopEnabled, metronome: t.metronome, playHeld: t.playHeld,
  };
}

export function summarize(app, detail = 'full') {
  const { store } = app;
  const p = store.project;
  const end = store.playlistEndStep();
  const basic = {
    name: p.name,
    revision: projectRevision(store),
    filePath: store.filePath,
    unsavedChanges: store.dirty,
    bpm: p.bpm,
    timeSig: p.timeSig,
    stepsPerBar: store.barSteps,
    ...(p.song ? { song: p.song } : {}),
    swing: p.swing,
    masterPitch: p.masterPitch,
    mode: p.mode,
    loop: p.loop ? { ...p.loop, enabled: app.transport.loopEnabled } : null,
    selected: { channel: p.selected.channel, pattern: p.selected.pattern, mixerTrack: p.selected.mixer },
    transport: transportInfo(app),
    playlist: { clipCount: p.playlist.clips.length, autoCrossfades: !!p.playlist.autoCrossfades, endStep: end, endBar: end / store.barSteps },
    counts: { channels: p.channels.length, patterns: p.patterns.length, markers: p.markers.length, automations: p.automations.length, samples: store.samples.size },
    history: { canUndo: store.undoStack.length > 0, canRedo: store.redoStack.length > 0, undoSteps: store.undoStack.length, redoSteps: store.redoStack.length },
  };
  if (detail === 'summary') return basic;
  const full = detail === 'full';
  const usedTracks = [];
  const perTrack = new Map();
  for (const c of p.playlist.clips) perTrack.set(c.track, (perTrack.get(c.track) || 0) + 1);
  p.playlist.tracks.forEach((t, i) => {
    if (perTrack.has(i) || t.mute || t.solo || t.mixer || t.color || t.name !== `Track ${i + 1}`) usedTracks.push({ track: i, name: t.name, mute: t.mute, solo: !!t.solo, mixer: t.mixer, clips: perTrack.get(i) || 0 });
  });
  const mixer = [];
  const used = store.usedMixerTracks();
  const inputs = full ? mixerSources(p) : null;
  for (let i = 0; i < MIXER_TRACKS; i++) {
    if (used.has(i)) mixer.push(full ? mixerTrackInfo(store, i, inputs) : { track: i, name: p.mixer[i].name });
  }
  return {
    ...basic,
    channels: p.channels.map((c) => full ? channelInfo(app, c) : { id: c.id, name: c.name, type: c.type, role: roleOf(c), mixer: c.mixer }),
    patterns: p.patterns.map((pat) => full ? patternInfo(store, pat) : { id: pat.id, name: pat.name, bars: pat.bars }),
    playlist: { ...basic.playlist, tracks: usedTracks },
    mixer,
    automations: p.automations.map((a) => automationInfo(store, a)),
    samples: [...store.samples].map(([id, s]) => ({
      id, name: s.name, bytes: s.data.byteLength,
      ...(s.buffer && { frames: s.buffer.length, sampleRate: s.buffer.sampleRate, channels: s.buffer.numberOfChannels }),
    })),
  };
}

export const paramReference = (type) => (PARAM_META[type] || []).map((m) => ({
  key: m.key, label: m.label, ...(m.type ? { type: m.type } : { type: 'number' }), ...(m.options ? { options: m.options } : {}),
  ...(m.min != null ? { min: m.min, max: m.max } : {}), default: m.def, ...(m.log ? { logarithmic: true } : {}), ...(m.step ? { step: m.step } : {}),
}));

export { noteName };
