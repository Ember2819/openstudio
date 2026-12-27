import { faderToGain, channelGain, clamp } from './util.js';
import { EFFECT_DEFS } from './audio/effects.js';
import { PARAM_META } from './audio/instruments.js';

// the tempo automation range (kept here rather than imported from tempo.js, which imports this module)
const TEMPO_MIN = 40;
const TEMPO_MAX = 240;

/**
 * Automation targets are small JSON descriptors so they can be saved with the project:
 *   { kind: 'mixer', track, param: 'vol' | 'pan' }
 *   { kind: 'fx', track, slot, key }
 *   { kind: 'channel', id, param: 'vol' | 'pan' }
 *   { kind: 'chparam', id, key }
 *   { kind: 'tempo' }  — read by the scheduler through the tempo map (src/tempo.js), not applied here
 * Values are stored normalised (0..1) in automation clips and mapped to the real range here.
 */

function range(store, t) {
  switch (t.kind) {
    case 'mixer':
      return t.param === 'pan' ? { min: -1, max: 1 } : { min: 0, max: 1 };
    case 'channel':
      return t.param === 'pan' ? { min: -1, max: 1 } : { min: 0, max: 1 };
    case 'fx': {
      const slot = store.project.mixer[t.track]?.fx[t.slot];
      const meta = slot && EFFECT_DEFS[slot.type].params.find((p) => p.key === t.key);
      // only continuous parameters can be automated (not choices or the sidechain's key input)
      return meta && meta.min != null && !meta.type ? { min: meta.min, max: meta.max, log: meta.log } : null;
    }
    case 'chparam': {
      const ch = store.channel(t.id);
      const meta = ch && PARAM_META[ch.type]?.find((p) => p.key === t.key);
      return meta && meta.min != null ? { min: meta.min, max: meta.max, log: meta.log } : null;
    }
    case 'tempo':
      return { min: TEMPO_MIN, max: TEMPO_MAX };
    default:
      return null;
  }
}

export function targetValid(store, t) {
  if (!t) return false;
  switch (t.kind) {
    case 'mixer': return Number.isInteger(t.track) && !!store.project.mixer[t.track] && (t.param === 'vol' || t.param === 'pan');
    case 'channel': return !!store.channel(t.id) && (t.param === 'vol' || t.param === 'pan');
    case 'fx': return Number.isInteger(t.track) && Number.isInteger(t.slot) && !!range(store, t);
    case 'chparam': return !!range(store, t);
    case 'tempo': return true;
    default: return false;
  }
}

export function normToValue(store, t, n) {
  const r = range(store, t);
  if (!r) return 0;
  n = clamp(n, 0, 1);
  return r.log ? r.min * Math.pow(r.max / r.min, n) : r.min + n * (r.max - r.min);
}

export function valueToNorm(store, t, v) {
  const r = range(store, t);
  if (!r) return 0;
  v = clamp(v, r.min, r.max);
  return clamp(r.log ? Math.log(v / r.min) / Math.log(r.max / r.min) : (v - r.min) / (r.max - r.min), 0, 1);
}

export function readTarget(store, t) {
  switch (t.kind) {
    case 'mixer': return store.project.mixer[t.track][t.param];
    case 'channel': return store.channel(t.id)?.[t.param] ?? 0;
    case 'fx': return store.project.mixer[t.track].fx[t.slot]?.params[t.key] ?? 0;
    case 'chparam': return store.channel(t.id)?.params[t.key] ?? 0;
    case 'tempo': return store.project.bpm;
    default: return 0;
  }
}

/**
 * Set a target's value (real units) in the project, as if its control had been turned, and return the store event
 * that tells the engine and the windows. Effect parameters also go straight to the live effect when `engine` is given.
 */
export function writeTarget(store, engine, t, v) {
  switch (t.kind) {
    case 'mixer': { const m = store.project.mixer[t.track]; if (!m) return null; m[t.param] = v; return 'mixer'; }
    case 'channel': { const ch = store.channel(t.id); if (!ch) return null; ch[t.param] = v; return 'channelMix'; }
    case 'fx': {
      const slot = store.project.mixer[t.track]?.fx[t.slot];
      if (!slot) return null;
      slot.params[t.key] = v;
      engine?.setEffectParam(t.track, t.slot, t.key, v);
      return 'mixer';
    }
    case 'chparam': { const ch = store.channel(t.id); if (!ch) return null; ch.params[t.key] = v; return 'channelParams'; }
    case 'tempo': store.project.bpm = Math.round(v * 1000) / 1000; return 'tempo';
    default: return null;
  }
}

export function describeTarget(store, t) {
  switch (t.kind) {
    case 'mixer': return `${store.project.mixer[t.track]?.name ?? 'Mixer'} — ${t.param === 'pan' ? 'Pan' : 'Volume'}`;
    case 'channel': return `${store.channel(t.id)?.name ?? 'Channel'} — ${t.param === 'pan' ? 'Pan' : 'Volume'}`;
    case 'fx': {
      const slot = store.project.mixer[t.track]?.fx[t.slot];
      const meta = slot && EFFECT_DEFS[slot.type].params.find((p) => p.key === t.key);
      return `${store.project.mixer[t.track]?.name} — ${slot ? EFFECT_DEFS[slot.type].name : 'FX'} ${meta?.label ?? ''}`;
    }
    case 'chparam': {
      const ch = store.channel(t.id);
      const meta = ch && PARAM_META[ch.type]?.find((p) => p.key === t.key);
      return `${ch?.name ?? 'Channel'} — ${meta?.label ?? t.key}`;
    }
    case 'tempo': return 'Tempo';
    default: return 'Automation';
  }
}

export function formatTarget(store, t, v) {
  switch (t.kind) {
    case 'mixer':
      if (t.param === 'pan') return Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'L' : 'R'}`;
      return `${Math.round((v / 0.8) * 100)}%`;
    case 'channel':
      return t.param === 'pan' ? (Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'L' : 'R'}`) : `${Math.round((v / 0.78) * 100)}%`;
    case 'fx': {
      const slot = store.project.mixer[t.track]?.fx[t.slot];
      const meta = slot && EFFECT_DEFS[slot.type].params.find((p) => p.key === t.key);
      return meta?.fmt ? meta.fmt(v) : v.toFixed(2);
    }
    case 'chparam': {
      const ch = store.channel(t.id);
      const meta = ch && PARAM_META[ch.type]?.find((p) => p.key === t.key);
      return meta?.fmt ? meta.fmt(v) : v.toFixed(2);
    }
    case 'tempo': return `${v.toFixed(2)} BPM`;
    default: return v.toFixed(2);
  }
}

/**
 * Evaluate sorted automation points. At a keyframe the new value wins, including
 * stacked points. A scheduled ramp ending at a jump needs the value just before it.
 */
export function curveAt(points, x, before = false) {
  if (!points.length) return 0;
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before ? points[mid].x < x : points[mid].x <= x) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return points[0].y;
  const a = points[lo - 1], b = points[lo];
  if (!b || a.curve === 'hold') return a.y;
  const t = (x - a.x) / (b.x - a.x);
  const k = a.curve === 'smooth' ? t * t * (3 - 2 * t) : t;
  return a.y + (b.y - a.y) * k;
}

/**
 * Trim at the curve value under the cut, or extend at the last value. Only unsliced
 * instances that covered the whole curve follow the change in its length.
 */
export function resizeAutomation(store, auto, len) {
  if (auto.len === len) return;
  const end = curveAt(auto.points, len);
  const first = curveAt(auto.points, 0);
  for (const c of store.project.playlist.clips) {
    if (c.type === 'auto' && c.autoId === auto.id && c.len === auto.len && !c.offset) c.len = len;
  }
  auto.len = len;
  auto.points = auto.points.filter((pt) => pt.x <= len);
  if (!auto.points.length || auto.points[0].x > 0) auto.points.unshift({ x: 0, y: first });
  if (auto.points.at(-1).x < len) auto.points.push({ x: len, y: end });
}

/** Apply `value` (real units) to the target. Audio params are ramped to value1 at time1 when given. */
export function applyTarget(store, engine, t, value, time, value1 = null, time1 = null) {
  const ctx = engine.ctx;
  const ramp = (param, v0, v1) => {
    param.setValueAtTime(v0, time);
    if (v1 != null && time1 != null) param.linearRampToValueAtTime(v1, time1);
  };
  switch (t.kind) {
    case 'mixer': {
      if (!store.project.mixer[t.track]) return;
      const strip = engine.track(t.track);
      if (t.param === 'pan') ramp(strip.pan.pan, value, value1);
      else ramp(strip.fader.gain, faderToGain(value), value1 == null ? null : faderToGain(value1));
      break;
    }
    case 'channel': {
      const node = engine.channelNodes.get(t.id);
      if (!node) return;
      if (t.param === 'pan') ramp(node.pan.pan, value, value1);
      else ramp(node.gain.gain, channelGain(value), value1 == null ? null : channelGain(value1));
      break;
    }
    case 'fx': {
      // effect parameters are plain properties, not AudioParams: apply them when the step actually sounds
      // (the scheduler runs ahead of the audio clock; offline renders apply them step by step instead)
      const apply = () => engine.setEffectParam(t.track, t.slot, t.key, value);
      const delay = engine.offline ? 0 : time - ctx.currentTime;
      if (delay > 0.005) setTimeout(apply, delay * 1000); else apply();
      break;
    }
    case 'chparam': {
      const ch = store.channel(t.id);
      if (ch) ch.params[t.key] = value;
      break;
    }
    default:
      break;
  }
}
