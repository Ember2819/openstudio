import { checkStep, checkClipTime } from './timeline.js';
import { clipSegment } from './clipedit.js';
import { TempoMap } from './tempo.js';
import { pruneGroups, remapGroups } from './playlistops.js';
import { automaticLayout, fixCrossfade } from './audio/crossfades.js';
import { applyTiming, retimeAudio, sourceRange } from './audio/cliprange.js';

export const TIME_EDITS = ['insert', 'delete', 'duplicate'];

const same = (a, b) => Math.abs(a - b) <= 5e-7;
const beforeCut = (step, cut) => step < cut && !same(step, cut);

export function changeLoop(loop, action, start, end) {
  if (!loop) return null;
  const length = end - start;
  const at = action === 'duplicate' ? end : start;
  if (same(loop.start, start) && same(loop.end, end)) {
    if (action === 'delete') return null;
    return { start: at, end: at + length };
  }
  if (action === 'delete') {
    const position = (step) => beforeCut(step, start) ? step : step < end || same(step, end) ? start : step - length;
    const a = position(loop.start), b = position(loop.end);
    return b > a ? { start: a, end: b } : null;
  }
  return {
    start: beforeCut(loop.start, at) ? loop.start : checkStep(loop.start + length),
    end: loop.end <= at || same(loop.end, at) ? loop.end : checkStep(loop.end + length),
  };
}

/**
 * Edit one half-open interval across the song. Build the full destination
 * first, with all tempo lanes in place, then resolve the moved recordings
 * from their original source seconds. No intermediate state reaches audio.
 */
export function editTime(store, action, start, end) {
  if (!TIME_EDITS.includes(action)) throw new RangeError('Choose insert, delete or duplicate.');
  checkStep(start);
  checkStep(end);
  if (end - start < 1e-6) throw new RangeError('Choose a time range with a positive length.');
  const p = store.project;
  const copy = action === 'duplicate', remove = action === 'delete';
  const length = end - start;
  const at = copy ? end : start;
  const shift = remove ? -length : length;
  const resume = remove ? end : at;
  if (copy) checkStep(end + length);
  const loop = changeLoop(p.loop, action, start, end);
  const source = p.playlist.clips.map((c) => ({ ...c }));
  const dest = [];
  let nextId = p.nextId;
  const uid = () => nextId++;
  const withClips = (clips) => ({
    project: { ...p, playlist: { ...p.playlist, clips } },
    automation: (id) => store.automation(id), samples: store.samples,
  });
  const input = withClips(source);
  const before = new TempoMap(input, 'song');
  const layout = automaticLayout(input, before);
  if (layout) for (const c of source) {
    const crosses = (point) => beforeCut(c.start, point) && beforeCut(point, c.start + c.len);
    if (crosses(start) || action !== 'insert' && crosses(end)) {
      fixCrossfade(layout, c, 'fadeIn');
      fixCrossfade(layout, c, 'fadeOut');
    }
  }
  const copies = [], recordings = [];
  let split = 0, removed = 0, moved = 0;
  function move(c, delta) {
    if (c.type === 'audio' && !c.stretch && before.varies) recordings.push({ c, range: sourceRange(c, before) });
    c.start = checkStep(remove && same(c.start, end) ? start : c.start + delta);
    dest.push(c);
  }
  for (const c of source) {
    const left = clipSegment(store, c, 0, at, before);
    const right = clipSegment(store, c, resume, Infinity, before);
    if (left) dest.push(left);
    if (copy) {
      const part = clipSegment(store, c, start, end, before);
      if (part) {
        const fresh = structuredClone(part);
        fresh.id = uid();
        move(fresh, length);
        copies.push(fresh);
      }
    }
    if (right) {
      if (left) { right.id = uid(); split++; }
      move(right, shift);
      moved++;
    } else if (!left) removed++;
  }
  remapGroups(copies, { uid });
  const output = withClips(dest);
  const after = new TempoMap(output, 'song');
  for (const { c, range } of recordings) applyTiming(c, retimeAudio(c, after, { range }));
  for (const c of dest) checkClipTime(c);
  pruneGroups(output);

  const markers = [];
  let markerChanges = 0;
  for (const marker of p.markers) {
    const inside = !beforeCut(marker.step, start) && beforeCut(marker.step, end);
    if (inside && remove) { markerChanges++; continue; }
    if (inside && copy) {
      markers.push({ ...marker, id: uid(), step: checkStep(marker.step + length) });
      markerChanges++;
    }
    if (!beforeCut(marker.step, resume)) {
      const step = remove && same(marker.step, end) ? start : marker.step + shift;
      markers.push({ ...marker, step: checkStep(step) });
      markerChanges++;
    } else markers.push(marker);
  }
  markers.sort((a, b) => a.step - b.step);
  store.transaction(() => {
    p.nextId = nextId;
    p.playlist.clips = dest;
    p.markers = markers;
    p.loop = loop;
  });
  store.emit('playlist');
  store.emit('loop');
  return { action, start, end, length, moved, split, removed, markerChanges, loop, copies: copies.map((c) => c.id) };
}
