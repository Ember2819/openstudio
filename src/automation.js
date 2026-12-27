import { checkStep } from './timeline.js';
import { splitCurve } from './automationcurve.js';
export { curveAt } from './automationcurve.js';
import { faderToGain, channelGain, clamp } from './util.js';
import { cutScale, fromCutPosition, toCutPosition } from './audio/equalizer.js';
import { EFFECT_DEFS } from './audio/effects.js';
import { PARAM_META } from './audio/instruments.js';

// the tempo automation range (kept here rather than imported from tempo.js, which imports this module)
const TEMPO_MIN = 40;
const TEMPO_MAX = 240;

/**
 * Automation targets are small JSON descriptors so they can be saved with the project:
 *   { kind: 'mixer', track, param: 'vol' | 'pan' }
 *   { kind: 'fx', track, slot, key }
 *   { kind: 'slotMix', track, slot }
 *   { kind: 'send', track, to }
 *   { kind: 'channel', id, param: 'vol' | 'pan' }
 *   { kind: 'chparam', id, key }
 *   { kind: 'tempo' }  — read by the scheduler through the tempo map (src/tempo.js), not applied here
 * Values are stored normalised (0..1) in automation clips and mapped to the real range here.
 */

export function targetRange(store, t) {
  switch (t.kind) {
    case 'send': return store.project.mixer[t.track]?.sends[t.to] != null ? { min: 0, max: 1 } : null;
    case 'slotMix': return store.project.mixer[t.track]?.fx[t.slot] ? { min: 0, max: 1 } : null;
    case 'mixer':
      return t.param === 'pan' ? { min: -1, max: 1 } : { min: 0, max: 1 };
    case 'channel':
      return t.param === 'pan' ? { min: -1, max: 1 } : { min: 0, max: 1 };
    case 'fx': {
      const slot = store.project.mixer[t.track]?.fx[t.slot];
      if (slot?.type === 'peq' && t.scale === 'cutDb' && (t.key === 'q1' || t.key === 'q7')) return cutScale;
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

export const sameTarget = (a, b) => a.kind === b.kind && a.track === b.track && a.slot === b.slot &&
  a.to === b.to && a.id === b.id && a.key === b.key && a.param === b.param;

export function automationName(store, auto) {
  return !auto.name || auto.followTarget ? describeTarget(store, auto.target) : auto.name;
}

export function targetValid(store, t) {
  if (!t) return false;
  switch (t.kind) {
    case 'mixer': return Number.isInteger(t.track) && !!store.project.mixer[t.track] && (t.param === 'vol' || t.param === 'pan');
    case 'channel': return !!store.channel(t.id) && (t.param === 'vol' || t.param === 'pan');
    case 'send': return Number.isInteger(t.track) && Number.isInteger(t.to) && !!targetRange(store, t);
    case 'slotMix':
    case 'fx': return Number.isInteger(t.track) && Number.isInteger(t.slot) && !!targetRange(store, t);
    case 'chparam': return !!targetRange(store, t);
    case 'tempo': return true;
    default: return false;
  }
}

export function normToValue(store, t, n) {
  const r = targetRange(store, t);
  if (!r) return 0;
  n = clamp(n, 0, 1);
  if (r === cutScale) return fromCutPosition(n);
  return r.log ? r.min * Math.pow(r.max / r.min, n) : r.min + n * (r.max - r.min);
}

export function valueToNorm(store, t, v) {
  const r = targetRange(store, t);
  if (!r) return 0;
  v = clamp(v, r.min, r.max);
  if (r === cutScale) return clamp(toCutPosition(v), 0, 1);
  return clamp(r.log ? Math.log(v / r.min) / Math.log(r.max / r.min) : (v - r.min) / (r.max - r.min), 0, 1);
}

export function readTarget(store, t) {
  switch (t.kind) {
    case 'send': return store.project.mixer[t.track]?.sends[t.to] ?? 0;
    case 'slotMix': return store.project.mixer[t.track]?.fx[t.slot]?.wet ?? 1;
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
    case 'send':
      if (!targetValid(store, t)) return null;
      store.project.mixer[t.track].sends[t.to] = v;
      return 'mixer';
    case 'slotMix':
      if (!targetValid(store, t)) return null;
      store.project.mixer[t.track].fx[t.slot].wet = v;
      return 'mixer';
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
    case 'send': return `${store.project.mixer[t.track]?.name} → ${store.project.mixer[t.to]?.name} — Send`;
    case 'slotMix': return `${store.project.mixer[t.track]?.name} — Slot ${t.slot + 1} mix`;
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
    case 'slotMix': return Math.round(v * 100) + '% wet';
    case 'send':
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
 * Trim at the curve value under the cut, or extend at the last value. Only unsliced
 * instances that covered the whole curve follow the change in its length.
 */
export function resizeAutomation(store, auto, len) {
  if (auto.len === len) return;
  checkStep(len);
  if (!(len > 0)) throw new RangeError('Automation length must be positive.');
  const whole = store.project.playlist.clips.filter((c) =>
    c.type === 'auto' && c.autoId === auto.id && c.len === auto.len && !c.offset);
  for (const c of whole) checkStep(c.start + len);
  const points = [...auto.points];
  if (points[0].x > 0) splitCurve(points, 0);
  const last = splitCurve(points, len);
  points.length = last + 1;
  // The outbound segment no longer exists. Extending the source later
  // should hold this value, even if the original segment was periodic.
  if (points[last].window) points[last] = { x: len, y: points[last].y };
  for (const c of whole) c.len = len;
  auto.len = len;
  auto.points = points;
}

/** Apply `value` (real units) to the target. Audio params are ramped to value1 at time1 when given. */
export function applyTarget(store, engine, t, value, time, value1 = null, time1 = null) {
  if (t.track != null && engine.controlDelay) {
    const delay = engine.controlDelay(t.track, t.slot, t.kind === 'slotMix');
    time += delay;
    if (time1 != null) time1 += delay;
  }
  const ramp = (param, v0, v1, dry = false) => {
    if (!engine.offline) {
      // Capture the underlying control on the first write. AudioParam
      // wrappers can outlive (or be recreated without) a cached level.
      const active = engine.automatedParams ??= new Map();
      if (!active.has(param)) {
        let base = engine.levels?.get(param);
        if (base == null) {
          const saved = readTarget(store, t);
          base = t.kind === 'send' || (t.kind === 'mixer' && t.param === 'vol') ? faderToGain(saved)
            : t.kind === 'channel' && t.param === 'vol' ? channelGain(saved) : dry ? 1 - saved : saved;
          engine.levels?.set(param, base);
        }
        active.set(param, base);
      }
    }
    param.setValueAtTime(v0, time);
    if (v1 != null && time1 != null) param.linearRampToValueAtTime(v1, time1);
  };
  switch (t.kind) {
    case 'send': {
      const entry = engine.sendNodes.get(`${t.track}:${t.to}`);
      if (entry) ramp(entry.node.gain, faderToGain(value), value1 == null ? null : faderToGain(value1));
      break;
    }
    case 'slotMix': {
      const blend = engine.fxInstances.get(`${t.track}:${t.slot}`)?.blend;
      if (!blend) break;
      ramp(blend.wet.gain, value, value1);
      ramp(blend.dry.gain, 1 - value, value1 == null ? null : 1 - value1, true);
      break;
    }
    case 'mixer': {
      if (!store.project.mixer[t.track] || (engine.plan && !engine.plan.tracks.has(t.track))) return;
      const strip = engine.track(t.track);
      if (t.param === 'pan') ramp(strip.pan.pan, value, value1);
      else ramp(strip.fader.gain, faderToGain(value), value1 == null ? null : faderToGain(value1));
      break;
    }
    case 'channel': {
      const node = engine.channelNodes.get(t.id);
      if (!node) return;
      const apply = (route) => {
        if (t.param === 'pan') ramp(route.pan.pan, value, value1);
        else ramp(route.gain.gain, channelGain(value), value1 == null ? null : channelGain(value1));
      };
      apply(node);
      for (const route of node.routes?.values() ?? []) apply(route);
      break;
    }
    case 'fx':
      engine.automateEffect(t, value, time);
      break;
    default:
      break;
  }
}
