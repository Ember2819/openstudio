import { effectSettings } from './effectpresets.js';
import { cleanShape } from './automationcurve.js';
// Repair old project records on a temporary store before any live listener sees them.
// Unknown instruments, ambiguous references and invalid connections require an explicit error.
import { COLORS, ROOT_NOTE, clamp, base64ToArrayBuffer } from './util.js';
import { PARAM_META } from './audio/instruments.js';
import { EFFECT_DEFS } from './audio/effects.js';
import { upgradeEq, cutScale } from './audio/equalizer.js';
import { checkPads, defaultPadKey } from './audio/pads.js';
import { assignSlices } from './audio/slicing.js';
import { MAX_CLIP_GAIN } from './audio/clipgain.js';
import { clearFade, FADE_KEYS, FADE_CURVES } from './audio/clipfades.js';
import { validZones } from './audio/zones.js';
import { validMixerOrder } from './mixerorder.js';
import { targetValid } from './automation.js';
import { checkTimeline } from './timeline.js';
import { clearTake, validTake } from './takegroups.js';
import { pruneGroups } from './playlistops.js';

const record = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const label = (name, fallback) => typeof name === 'string' && name.trim() ? name : fallback;
const color = (v, fallback = null) => typeof v === 'string' && /^#[a-f0-9]{6}$/i.test(v) ? v : fallback;
const number = (v, min, max, fallback) => Number.isFinite(v) ? clamp(v, min, max) : fallback;
// Leave headroom for the next generated ids even in a damaged file.
const identifier = (id) => Number.isSafeInteger(id) && id >= 0 && id < Number.MAX_SAFE_INTEGER / 2;
const index = (v, list) => Number.isInteger(v) && v >= 0 && v < list.length ? v : 0;

function readSamples(samples, external) {
  if (!external && !record(samples)) throw new Error('Invalid sample library');
  const entries = external ?? Object.entries(samples).map(([id, sample]) => ({ ...sample, id }));
  const out = new Map();
  for (const sample of entries) {
    const id = Number(sample?.id);
    if (!identifier(id) || String(id) !== String(sample.id) || out.has(id)) throw new Error('Invalid or duplicate sample id');
    if (external ? !(sample.data instanceof ArrayBuffer) : typeof sample.data !== 'string') throw new Error('Invalid sample data');
    const data = external ? sample.data : base64ToArrayBuffer(sample.data);
    out.set(id, { name: label(sample.name, 'Sample ' + id), data, buffer: null });
  }
  return out;
}

function parameters(schema, saved) {
  const params = record(saved) ? saved : {};
  for (const m of schema) {
    const v = params[m.key];
    if (m.type === 'select') params[m.key] = m.options.includes(v) ? v : m.def;
    else if (m.type === 'toggle') params[m.key] = typeof v === 'boolean' ? v : m.def;
    else {
      const value = number(v, m.min, m.max, m.def);
      params[m.key] = m.type === 'track' ? Math.round(value) : value;
    }
  }
  return params;
}

function normalizeMixer(store, defaults, saved, oldEq) {
  const mixer = store.project.mixer = defaults.map((b, i) => {
    const m = saved?.[i];
    if (!record(m)) return b;
    const out = { ...b, ...m, sends: {} };
    out.name = label(m.name, b.name);
    out.color = color(m.color);
    out.vol = number(m.vol, 0, 1, b.vol);
    out.pan = number(m.pan, -1, 1, b.pan);
    out.mute = m.mute === true;
    out.solo = i > 0 && m.solo === true;
    if (m.bypass !== true) delete out.bypass;
    if (!(i && Number.isInteger(m.group) && m.group >= 1 && m.group <= 8)) delete out.group;
    out.fx = b.fx.map((_, k) => {
      const fx = m.fx?.[k];
      if (fx == null) return null;
      if (!record(fx) || typeof fx.type !== 'string' || !Object.hasOwn(EFFECT_DEFS, fx.type)) throw new Error('Unknown effect on ' + out.name + ', slot ' + (k + 1));
      // The old delay called its stereo-preserving path "mono".
      if (fx.type === 'delay' && fx.params?.sync == null && fx.params?.mode === 'mono') fx.params.mode = 'stereo';
      if (fx.type === 'peq') {
        if (!record(fx.params)) fx.params = {};
        if (upgradeEq(fx.params)) oldEq.add(fx);
      }
      fx.params = parameters(EFFECT_DEFS[fx.type].params, fx.params);
      if (['A', 'B'].includes(fx.compare?.active) && record(fx.compare.other)) {
        const params = parameters(EFFECT_DEFS[fx.type].params, fx.compare.other);
        fx.compare = { active: fx.compare.active, other: effectSettings({ type: fx.type, params }) };
      } else delete fx.compare;
      fx.on = fx.on !== false;
      if (Number.isFinite(fx.wet)) fx.wet = clamp(fx.wet, 0, 1);
      else delete fx.wet;
      return fx;
    });
    return out;
  });
  mixer.forEach((m, i) => {
    const sends = saved?.[i]?.sends ?? {};
    if (!record(sends)) throw new Error('Invalid sends on ' + m.name);
    for (const [key, level] of Object.entries(sends)) {
      const to = Number(key);
      if (!i || !index(to, mixer) || String(to) !== key || !Number.isFinite(level)) throw new Error('Invalid mixer send on ' + m.name);
      if (store.wouldCycle(i, to)) throw new Error('Feedback loop in mixer sends on ' + m.name);
      m.sends[to] = clamp(level, 0, 1);
    }
  });
}

function normalizeIds(store) {
  const p = store.project;
  let next = identifier(p.nextId) ? Math.max(1, p.nextId) : 1;
  const reserve = (id) => { next = Math.max(next, id + 1); };
  const missing = [];
  for (const [name, items] of [
    ['channel', p.channels], ['pattern', p.patterns], ['clip', p.playlist.clips],
    ['automation', p.automations], ['marker', p.markers],
  ]) {
    const seen = new Set();
    for (const item of items) {
      if (!record(item)) throw new Error('Invalid ' + name);
      if (item.id == null) { missing.push(item); continue; }
      if (!identifier(item.id) || seen.has(item.id)) throw new Error('Invalid or duplicate ' + name + ' id');
      seen.add(item.id);
      reserve(item.id);
    }
  }
  for (const c of p.playlist.clips) {
    if (typeof c.group === 'string' && /^g[0-9]{1,15}$/.test(c.group)) reserve(Number(c.group.slice(1)));
    if (validTake(c)) reserve(Number(c.takeGroup.slice(1)));
    else clearTake(c);
  }
  for (const id of store.samples.keys()) reserve(id);
  p.nextId = next;
  for (const item of missing) item.id = store.uid();
}

function normalizePattern(pat, i) {
  pat.name = label(pat.name, 'Pattern ' + (i + 1));
  pat.color = color(pat.color, COLORS[(i + 3) % COLORS.length]);
  pat.bars = Number.isSafeInteger(pat.bars) && pat.bars > 0 ? pat.bars : 1;
  pat.notes ??= {};
  if (!record(pat.notes)) throw new Error('Invalid pattern notes');
  for (const list of Object.values(pat.notes)) {
    if (!Array.isArray(list)) throw new Error('Invalid notes in ' + pat.name);
    for (const n of list) {
      if (!Number.isInteger(n?.p) || n.p < 0 || n.p > 127 || !Number.isFinite(n.s) || n.s < 0 || !(n.l > 0 && Number.isFinite(n.s + n.l))) {
        throw new Error('Invalid notes in ' + pat.name);
      }
      n.v = number(n.v, 0, 1, 0.78);
      for (const key of ['pan', 'mx', 'my']) if (key in n) n[key] = number(n[key], -1, 1, 0);
      if ('fine' in n) n.fine = number(n.fine, -120, 120, 0);
    }
  }
}

function normalizeChannel(store, ch, i) {
  if (typeof ch.type !== 'string' || !Object.hasOwn(PARAM_META, ch.type)) throw new Error('Unknown instrument on channel ' + (i + 1));
  ch.name = label(ch.name, 'Channel ' + (i + 1));
  ch.params = parameters(PARAM_META[ch.type], ch.params);
  ch.vol = number(ch.vol, 0, 1, 0.78);
  ch.pan = number(ch.pan, -1, 1, 0);
  ch.color = color(ch.color, COLORS[(i * 5) % COLORS.length]);
  ch.rootPitch = number(ch.rootPitch, 0, 127, ROOT_NOTE);
  ch.mixer = index(ch.mixer, store.project.mixer);
  ch.mute = ch.mute === true;
  ch.solo = ch.solo === true;
  if (ch.type === 'pads') {
    checkPads(store, ch.pads);
    ch.rootPitch = defaultPadKey(ch.pads);
  } else delete ch.pads;
  if (ch.zones !== undefined && !(validZones(ch.zones) && ch.zones.every((z) => store.samples.has(z.sampleId)))) delete ch.zones;
  if (ch.slices !== undefined && !(Array.isArray(ch.slices) && ch.slices[0] === 0 &&
      ch.slices.every((x, k) => Number.isFinite(x) && x >= 0 && x < 1 && (k === 0 || x > ch.slices[k - 1])))) delete ch.slices;
  if (!ch.slices || !Number.isInteger(ch.unslicedRoot) || ch.unslicedRoot < 0 || ch.unslicedRoot > 127) delete ch.unslicedRoot;
  if (ch.type === 'sampler' && ch.slices?.length <= 128) assignSlices(ch, ch.slices);
}

function normalizeClip(c, tracks, mixer) {
  c.type ||= 'pattern';
  if (!['pattern', 'audio', 'auto'].includes(c.type)) throw new Error('Invalid playlist clip type');
  c.start = Math.max(0, c.start);
  c.offset = Number.isFinite(c.offset) ? Math.max(0, c.offset) : 0;
  c.track = Number.isInteger(c.track) ? clamp(c.track, 0, tracks.length - 1) : 0;
  c.mute = c.mute === true;
  if (c.type !== 'audio' || !Number.isInteger(c.mixer) || !mixer[c.mixer]) delete c.mixer;
  if (c.type !== 'audio') return;
  if ('pan' in c) c.pan = number(c.pan, -1, 1, 0);
  if (c.manualFades !== true) delete c.manualFades;
  if ('gain' in c) c.gain = number(c.gain, 0, MAX_CLIP_GAIN, 1);
  if ('pitch' in c) c.pitch = number(c.pitch, -24, 24, 0);
  for (const key of FADE_KEYS) {
    const length = number(c[key], 0, c.len, 0);
    if (!length) { clearFade(c, key); continue; }
    c[key] = length;
    if (!FADE_CURVES.includes(c[key + 'Curve'])) delete c[key + 'Curve'];
    if (key + 'Tension' in c) c[key + 'Tension'] = number(c[key + 'Tension'], -1, 1, 0);
    const phase = c[key + 'Range'];
    if (!Array.isArray(phase) || phase.length !== 2 || !phase.every(Number.isFinite) ||
        phase[0] < 0 || phase[1] > 1 || phase[0] > phase[1]) delete c[key + 'Range'];
  }
  if (c.stretch && (!['stretch', 'resample'].includes(c.stretch.mode) || !Number.isFinite(c.stretch.bpm) || c.stretch.bpm < 1 || c.stretch.bpm > 1000)) delete c.stretch;
}

export function loadProjectData(store, base, raw, samples) {
  const { samples: embedded = {}, ...project } = raw;
  store.samples = readSamples(embedded, samples);
  const p = store.project = { ...base, ...project };
  p.name = label(p.name, base.name);
  p.bpm = number(p.bpm, 10, 522, base.bpm);
  p.masterPitch = number(p.masterPitch, -12, 12, 0);
  p.swing = number(p.swing, 0, 1, 0);
  if (p.mode !== 'song') p.mode = 'pattern';
  if (!Number.isFinite(p.loop?.start) || !Number.isFinite(p.loop?.end) || p.loop.start < 0 || p.loop.start >= p.loop.end) p.loop = null;
  const oldEq = new Set();
  normalizeMixer(store, base.mixer, project.mixer, oldEq);
  // Preserve strip identities (and seeded effect tails) from older
  // projects. New inserts are appended in their natural order.
  if (!validMixerOrder(p, project.mixer?.length)) delete p.mixerOrder;
  else while (p.mixerOrder.length < p.mixer.length) p.mixerOrder.push(p.mixerOrder.length);
  p.selected = { ...base.selected, ...p.selected };
  p.selected.mixer = index(p.selected.mixer, p.mixer);
  p.automations = Array.isArray(p.automations) ? p.automations : [];
  p.markers = (Array.isArray(p.markers) ? p.markers : []).filter((m) => Number.isFinite(m?.step) && m.step >= 0);
  for (const m of p.markers) m.name = label(m.name, 'Marker');
  const pl = p.playlist;
  p.playlist = {
    ...(pl?.autoCrossfades === true ? { autoCrossfades: true } : {}),
    tracks: base.playlist.tracks.map((t, i) => {
      const saved = pl?.tracks?.[i];
      if (!record(saved)) return t;
      return { ...t, ...saved, name: label(saved.name, t.name), color: color(saved.color), mute: saved.mute === true, solo: saved.solo === true, mixer: index(saved.mixer, p.mixer) };
    }),
    clips: (Array.isArray(pl?.clips) ? pl.clips : []).filter((c) => Number.isFinite(c?.start) && Number.isFinite(c.len) && c.len > 0),
  };
  normalizeIds(store);
  for (const c of p.playlist.clips) normalizeClip(c, p.playlist.tracks, p.mixer);
  pruneGroups(store);
  p.channels.forEach((ch, i) => normalizeChannel(store, ch, i));
  p.patterns.forEach(normalizePattern);
  if (!p.patterns.length) store._addPattern();
  if (!store.pattern(p.selected.pattern)) p.selected.pattern = p.patterns[0].id;
  if (!store.channel(p.selected.channel)) p.selected.channel = p.channels[0]?.id ?? null;
  for (const a of p.automations) {
    if (!record(a.target) || !Array.isArray(a.points) || !a.points.length || a.points.some((pt) => !Number.isFinite(pt?.x) || pt.x < 0 || !Number.isFinite(pt.y))) {
      throw new Error('Invalid automation curve');
    }
    a.name = label(a.name, 'Automation');
    a.color = color(a.color, '#c9a04f');
    a.points.sort((x, y) => x.x - y.x);
    for (const pt of a.points) { pt.y = clamp(pt.y, 0, 1); cleanShape(pt); }
    if (!Number.isFinite(a.len) || a.len <= 0) a.len = a.points.at(-1).x || store.barSteps;
  }
  checkTimeline(store);
  p.controllerLinks = (Array.isArray(p.controllerLinks) ? p.controllerLinks : []).filter((l) =>
    Number.isInteger(l?.cc) && l.cc >= 0 && l.cc <= 127 && Number.isInteger(l.channel) && l.channel >= -1 && l.channel <= 15 && targetValid(store, l.target));
  if (oldEq.size) {
    for (const { target: t } of [...p.automations, ...p.controllerLinks]) {
      if (t.kind === 'fx' && (t.key === 'q1' || t.key === 'q7') && oldEq.has(p.mixer[t.track]?.fx?.[t.slot])) t.scale = cutScale.scale;
    }
  }
}
