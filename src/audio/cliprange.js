import { checkClipTime } from '../timeline.js';
import { clipSourceTime } from './cliptime.js';

// Audio in the playlist is positioned in steps. To change playback mode
// without losing a trim, convert through the source's elapsed seconds. For
// reversed audio the offset is measured from the end in both directions.
export function sourceRange(clip, map) {
  const { start, len, fadeIn = 0, fadeOut = 0 } = clip;
  const at = (step) => clipSourceTime(clip, step, 0, map);
  const from = at(start), to = at(start + len);
  return {
    from, to,
    fadeIn: fadeIn > 0 ? at(start + Math.min(fadeIn, len)) - from : 0,
    fadeOut: fadeOut > 0 ? to - at(start + len - Math.min(fadeOut, len)) : 0,
  };
}

export function stepsBefore(map, end, seconds) {
  const t = map.timeAt(end) - seconds;
  return end - (t < 0 ? t / map.stepDur(0) : map.stepAt(t));
}

const round = (step) => Math.round(step * 1e6) / 1e6;

/** Return a copy. Pass a full source duration explicitly to reset both trims. */
export function retimeAudio(clip, map, { start = clip.start, stretch = clip.stretch, range = sourceRange(clip, map), fit } = {}) {
  const from = fit == null ? range.from : 0;
  const length = fit == null ? range.to - range.from : fit;
  if (!(length > 0) || !(from >= 0)) throw new RangeError('Choose an audio range with positive duration.');
  const out = { ...clip, start };
  if (stretch) {
    if (!(stretch.bpm > 0) || !Number.isFinite(stretch.bpm) || !['stretch', 'resample'].includes(stretch.mode))
      throw new RangeError('Choose a playback mode and source tempo.');
    out.stretch = { ...stretch };
  } else delete out.stretch;

  const steps = (t) => stretch ? t * stretch.bpm / 15 : map.stepAt(map.timeAt(start) + t) - start;
  out.offset = from ? Math.max(0, round(stretch ? steps(from) : stepsBefore(map, start, from))) : 0;
  out.len = Math.max(0.000001, round(steps(length)));
  const fade = (key, value) => {
    if (range[key] > 0) out[key] = Math.min(out.len, Math.max(0.000001, round(value)));
    else delete out[key];
  };
  fade('fadeIn', steps(Math.min(range.fadeIn ?? 0, length)));
  fade('fadeOut', out.len - steps(Math.max(0, length - (range.fadeOut ?? 0))));
  checkClipTime(out);
  return out;
}

/** Write only timing fields so a pasted clip keeps its new id, lane and group. */
export function applyTiming(clip, next) {
  for (const key of ['start', 'offset', 'len', 'stretch', 'fadeIn', 'fadeOut']) {
    if (next[key] == null) delete clip[key];
    else clip[key] = next[key];
  }
}
