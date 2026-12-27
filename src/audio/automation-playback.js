import { controlRamps } from './control-ramp.js';
import { applyTarget, curveAt, normToValue, readTarget, targetValid } from '../automation.js';

// One lookup per scheduling tick (or per offline render). A lane is the clips that
// control a single parameter. As for tempo, the most recent start takes precedence.
const generations = new WeakMap();
export function automationLanes(store, generation, preMaster = false) {
  if (!store.project.automations.length) return null;
  if (generation && generations.has(generation)) return generations.get(generation);
  const lanes = { instruments: new Map(), controls: [] };
  const byTarget = new Map();
  const autos = new Map(store.project.automations.map((a) => [a.id, a]));
  for (const clip of store.project.playlist.clips) {
    if (clip.type !== 'auto' || clip.mute || store.project.playlist.tracks[clip.track]?.mute) continue;
    const auto = autos.get(clip.autoId);
    const target = auto?.target;
    if (!target || target.kind === 'tempo' || !targetValid(store, target)) continue;
    if (preMaster && target.track === 0) continue;
    const key = [target.kind, target.track, target.to, target.slot, target.id, target.key, target.param].join(':');
    let lane = byTarget.get(key);
    if (!lane) {
      lane = { target, clips: [] };
      byTarget.set(key, lane);
      if (target.kind === 'chparam') {
        if (!lanes.instruments.has(target.id)) lanes.instruments.set(target.id, []);
        lanes.instruments.get(target.id).push(lane);
      } else lanes.controls.push(lane);
    }
    // Two clips may drive the same knob using different scaling (a
    // migrated resonance curve and a new one). Precedence stays per knob.
    lane.clips.push({ target, start: clip.start, end: clip.start + clip.len, offset: clip.offset || 0, points: auto.points });
  }
  for (const lane of byTarget.values()) lane.clips.sort((a, b) => a.start - b.start);
  if (generation) generations.set(generation, lanes);
  return lanes;
}

function lastBefore(list, x, field) {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid][field] <= x) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

function value(store, clip, pos, before = false) {
  const local = Math.min(pos, clip.end) - clip.start + clip.offset;
  return normToValue(store, clip.target, curveAt(clip.points, local, before));
}

/** Voices get their own values at onset. Never overwrite the editable preset during playback. */
export function channelAt(store, lanes, channel, step) {
  const inst = lanes?.instruments.get(channel.id);
  if (!inst) return channel;
  let params;
  for (const { target, clips } of inst) {
    const c = clips[lastBefore(clips, step, 'start')];
    if (!c) continue;
    params ??= { ...channel.params };
    params[target.key] = value(store, c, step);
  }
  return params ? { ...channel, params } : channel;
}

/** Schedule ramps between keyframes and preserve jumps (hold curves and stacked points). */
export function scheduleControls(store, engine, lanes, from, to, time, sd, first) {
  if (!lanes?.controls.length) return;
  const at = (pos) => time + (pos - from) * sd;
  for (const { target, clips } of lanes.controls) {
    let i = lastBefore(clips, from, 'start');
    const prior = clips[i];
    if (first && (!prior || prior.end <= from)) {
      applyTarget(store, engine, target, prior ? value(store, prior, from) : readTarget(store, target), time);
    }
    for (i = Math.max(0, i); i < clips.length && clips[i].start < to; i++) {
      const c = clips[i];
      const start = Math.max(from, c.start);
      const end = Math.min(c.end, clips[i + 1]?.start ?? Infinity, to);
      if (start >= end) continue;
      const local = start - c.start + c.offset;
      const until = end - c.start + c.offset;
      const base = at(start);
      controlRamps(c.points, local, until, target, sd, engine.ctx?.sampleRate, (x, y, next, last) => {
        const v0 = normToValue(store, c.target, y);
        const v1 = last == null ? null : normToValue(store, c.target, last);
        applyTarget(store, engine, target, v0, base + (x - local) * sd, v1, next == null ? null : base + (next - local) * sd);
      });
      if (end === c.end && clips[i + 1]?.start !== end) {
        applyTarget(store, engine, target, value(store, c, end), at(end));
      }
    }
  }
}
