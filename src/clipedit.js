// Non-destructive playlist edits shared by the desktop editor and MCP.
// Callers own undo grouping and notifications.
import { clamp } from './util.js';
import { checkClipTime, MAX_STEP } from './timeline.js';
import { sweepTest } from './sweep.js';
import { applyTiming, retimeAudio, sourceRange } from './audio/cliprange.js';
import { automaticLayout, fixCrossfade } from './audio/crossfades.js';
import { splitFades } from './audio/clipfades.js';
import { TempoMap } from './tempo.js';
import { remapGroups } from './playlistops.js';

export function clipBounds(clips) {
  let start = Infinity, end = 0, top = Infinity, bottom = 0;
  for (const c of clips) {
    start = Math.min(start, c.start);
    end = Math.max(end, c.start + c.len);
    top = Math.min(top, c.track);
    bottom = Math.max(bottom, c.track + 1);
  }
  return Number.isFinite(start) ? { start, end, top, bottom } : null;
}

const mod = (v, period) => (v % period + period) % period;
const typeOf = (clip) => clip.type || 'pattern';

function sourceOffset(store, clip, delta) {
  const value = (clip.offset || 0) + delta;
  if (typeOf(clip) !== 'pattern') return clamp(value, 0, MAX_STEP);
  const pattern = store.pattern(clip.pat);
  return pattern ? mod(value, store.patternSteps(pattern)) : 0;
}

/** Keep the source under the untrimmed edge fixed, even for very short clips. */
export function trimClip(store, clip, side, delta) {
  const c = { ...clip };
  const minimum = Math.min(1 / 16, clip.len);
  if (side === 'left') {
    const earliest = typeOf(clip) === 'pattern' ? -clip.start : -Math.min(clip.start, clip.offset || 0);
    const amount = clamp(delta, earliest, clip.len - minimum);
    c.start += amount;
    c.len -= amount;
    c.offset = sourceOffset(store, clip, amount);
  } else {
    c.len = clamp(c.len + delta, minimum, MAX_STEP - c.start);
  }
  if (c.fadeIn > c.len) c.fadeIn = c.len;
  if (c.fadeOut > c.len) c.fadeOut = c.len;
  checkClipTime(c);
  return c;
}

/** Positive slip advances into the source. Pattern offsets wrap. */
export function slipOffset(store, clip, steps, map) {
  const next = sourceOffset(store, clip, steps);
  if (typeOf(clip) === 'pattern') return next;
  let max = MAX_STEP;
  if (clip.type === 'auto') {
    const auto = store.automation(clip.autoId);
    if (auto) max = auto.len - clip.len;
  } else {
    const source = store.samples.get(clip.sampleId)?.buffer;
    if (source && clip.stretch?.bpm > 0) max = source.duration * clip.stretch.bpm / 15 - clip.len;
    else if (source && map) {
      const earliest = map.timeAt(clip.start + clip.len) - source.duration;
      const step = earliest < 0 ? earliest / map.stepDur(0) : map.stepAt(earliest);
      max = clip.start - step;
    }
  }
  // An already extended clip must not jump when first clicked.
  return Math.min(Math.max(max, clip.offset || 0), next);
}

// Work on copies so a range edit can inspect several intervals in the
// original tempo map before shifting any of the tempo clips themselves.
function split(store, left, at, map) {
  const into = at - left.start;
  const right = { ...left, start: at, len: left.len - into, offset: sourceOffset(store, left, into) };
  left.len = into;
  if (left.type === 'audio') splitFades(left, right, map);
  return right;
}

/** Keep just the material between two absolute positions. */
export function clipSegment(store, clip, from, to, map) {
  // Half the timeline's smallest unit absorbs arithmetic like 0.1 + 0.2
  // without dropping a one-unit recording on either side of the boundary.
  const eps = 5e-7;
  const end = clip.start + clip.len;
  if (to <= from || clip.start >= to - eps || end <= from + eps) return null;
  let part = { ...clip };
  if (from > part.start + eps) part = split(store, part, from, map);
  if (to < end - eps) split(store, part, to, map);
  return part;
}

/** Keep the left id, make a new right id, and keep groups and source continuity. */
export function sliceClip(store, clip, at, layout) {
  if (!(at > clip.start + 1e-6 && at < clip.start + clip.len - 1e-6)) return null;
  if (clip.type === 'audio' && store.project.playlist.autoCrossfades) {
    layout ??= automaticLayout(store);
    fixCrossfade(layout, clip, 'fadeIn');
    fixCrossfade(layout, clip, 'fadeOut');
  }
  const left = { ...clip };
  const right = split(store, left, at, new TempoMap(store, 'song'));
  const made = store.addClip(structuredClone(right));
  for (const k of Object.keys(clip)) if (!Object.hasOwn(left, k)) delete clip[k];
  Object.assign(clip, left);
  return made;
}

const natural = (c) => c.type === 'audio' && !c.stretch;
const tempoClip = (store, c) => c.type === 'auto' && store.automation(c.autoId)?.target?.kind === 'tempo';

/** Capture once at pointer-down or Copy. A preceding tempo edit may disappear on Cut. */
export function captureSources(store, clips, clipboard = false) {
  if (!clips.some(natural)) return null;
  const map = new TempoMap(store, 'song');
  if (!clipboard && !map.varies && !clips.some((c) => tempoClip(store, c))) return null;
  return clips.map((c) => natural(c) ? sourceRange(c, map) : null);
}

/** Preview the destination tempo if the move includes its own tempo clips. */
function destinationTempo(store, moved, copy) {
  if (!moved.some((c) => tempoClip(store, c))) return new TempoMap(store, 'song');
  const p = store.project;
  const replacements = new Map(moved.map((c) => [c.id, c]));
  const clips = copy ? [...p.playlist.clips, ...moved] : p.playlist.clips.map((c) => replacements.get(c.id) ?? c);
  return new TempoMap({
    project: { ...p, playlist: { ...p.playlist, clips } },
    automation: (id) => store.automation(id),
  }, 'song');
}

/** Keep natural recordings on the same recorded frames. Tempo-locked clips stay on the grid. */
export function movePlan(store, clips, steps, tracks = 0, sources = captureSources(store, clips), copy = false) {
  const moved = clips.map((c) => ({ ...c, start: c.start + steps, track: c.track + tracks }));
  const map = sources && destinationTempo(store, moved, copy);
  moved.forEach((c, i) => {
    if (!store.project.playlist.tracks[c.track]) throw new RangeError('Destination outside the playlist');
    if (sources?.[i]) applyTiming(c, retimeAudio(c, map, { range: sources[i] }));
    checkClipTime(c);
  });
  return moved;
}

/** Clone only after every destination has been checked, keeping groups independent. */
export function copyClips(store, clips, steps, tracks = 0, sources) {
  const copies = structuredClone(movePlan(store, clips, steps, tracks, sources, true));
  const made = copies.map((c) => store.addClip(c));
  remapGroups(made, store);
  return made;
}

/** Plan a contiguous paint stroke without covering existing clips, even if the pointer skips cells. */
export function paintStarts(clips, track, origin, length, a, b) {
  if (!(length > 0)) return [];
  const first = Math.max(Math.min(a, b), Math.ceil(-origin / length));
  const last = Math.min(Math.max(a, b), Math.floor((MAX_STEP - origin) / length) - 1);
  if (last < first) return [];
  if (last - first >= 65536) throw new RangeError('Zoom in or paint a shorter range of clips.');
  const lo = origin + first * length, hi = origin + (last + 1) * length;
  const lane = clips.filter((c) => c.track === track && c.start < hi && c.start + c.len > lo)
    .sort((x, y) => x.start - y.start);
  let j = 0;
  const result = [];
  for (let i = first; i <= last; i++) {
    const start = origin + i * length;
    while (j < lane.length && lane[j].start + lane[j].len <= start + 1e-6) j++;
    if (!lane[j] || lane[j].start >= start + length - 1e-6) result.push(start);
  }
  return result;
}

/** Intersections with a pointer path, in timeline steps and fractional track rows. */
export function sweptClips(clips, from, to) {
  const crossed = sweepTest(from, to);
  return clips.filter((c) => crossed(c.track, c.start, c.len));
}
