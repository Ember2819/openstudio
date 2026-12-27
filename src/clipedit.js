// Non-destructive playlist edits shared by the desktop editor and MCP.
// Callers own undo grouping and notifications.
import { clamp } from './util.js';
import { checkClipTime, MAX_STEP } from './timeline.js';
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

/** Keep the left id, make a new right id, and keep groups and source continuity. */
export function sliceClip(store, clip, at) {
  if (!(at > clip.start + 1e-6 && at < clip.start + clip.len - 1e-6)) return null;
  const into = at - clip.start;
  const right = store.addClip({ ...structuredClone(clip), start: at, len: clip.len - into,
    offset: sourceOffset(store, clip, into) });
  clip.len = into;
  if (clip.type === 'audio') {
    // Do not copy outer fades onto the new cut.
    delete clip.fadeOut;
    delete right.fadeIn;
    if (clip.fadeIn > clip.len) clip.fadeIn = clip.len;
    if (right.fadeOut > right.len) right.fadeOut = right.len;
  }
  return right;
}

/** Clone only after every destination has been checked, keeping groups independent. */
export function copyClips(store, clips, steps, tracks = 0) {
  const copies = structuredClone(clips);
  for (const c of copies) {
    c.start += steps;
    c.track += tracks;
    checkClipTime(c);
    if (!store.project.playlist.tracks[c.track]) throw new RangeError('Destination outside the playlist');
  }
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
  const dx = to.step - from.step, dy = to.row - from.row;
  return clips.filter((c) => {
    let a = 0, b = 1;
    if (dy) {
      a = Math.max(a, (c.track + (dy < 0 ? 1 : 0) - from.row) / dy);
      b = Math.min(b, (c.track + (dy < 0 ? 0 : 1) - from.row) / dy);
    } else if (Math.floor(from.row) !== c.track) return false;
    if (a > b) return false;
    const left = from.step + dx * (dx < 0 ? b : a);
    const right = from.step + dx * (dx < 0 ? a : b);
    return right >= c.start && left < c.start + c.len;
  });
}
