import { movePlan, clipBounds } from './clipedit.js';
import { checkClipTime, MAX_STEP } from './timeline.js';
import { clamp } from './util.js';

export function checkedPlacement(store, { type, source, track, start, len, offset, mute }) {
  if (type !== 'pattern' && type !== 'auto') throw new Error('Choose a pattern or automation.');
  if (!Number.isInteger(track) || !store.project.playlist.tracks[track]) throw new RangeError('Choose a Playlist track.');
  const clip = { type, track, start, len, offset, mute: !!mute };
  if (type === 'pattern') {
    if (!store.pattern(source)) throw new Error('Choose a pattern.');
    clip.pat = source;
  } else {
    if (!store.automation(source)) throw new Error('Choose an automation.');
    clip.autoId = source;
  }
  if (!(start >= 0)) throw new RangeError('Enter the start as a bar or bar and step.');
  if (!(len >= 1e-6)) throw new RangeError('The length must be positive.');
  if (!(offset >= 0)) throw new RangeError('Enter a positive offset or zero.');
  checkClipTime(clip);
  return clip;
}

/** A group stops as a unit at the first or last lane and at step zero. */
export function nudgeClips(store, list, steps, tracks) {
  const bounds = clipBounds(list);
  if (!bounds) return;
  const ds = clamp(steps, -bounds.start, MAX_STEP - bounds.end);
  const dt = clamp(tracks, -bounds.top, store.project.playlist.tracks.length - bounds.bottom);
  if (!ds && !dt) return;
  const next = movePlan(store, list, ds, dt);
  store.transaction(() => list.forEach((c, i) => Object.assign(c, next[i])));
  store.emit('playlist');
}
