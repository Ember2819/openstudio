import { faderToGain, channelGain } from '../util.js';
import { pointIndex, segmentAt, segmentBreaks } from '../automationcurve.js';

const identity = (x) => x;

/** Express one span of a drawn curve as short linear ramps. Check error
 * after converting the normalized fader position to actual signal gain.
 * Checking just the midpoint would miss a symmetric S-shaped segment. */
function ramp(emit, level, at, start, end, first, last, min, depth = 0) {
  if (depth < 8 && end - start > min) {
    const middle = (start + end) / 2;
    const value = at(middle);
    const a = level(first), d = level(last) - a;
    if (Math.abs(level(value) - a - 0.5 * d) > 0.0004 ||
      Math.abs(level(at((start + middle) / 2)) - a - 0.25 * d) > 0.0004 ||
      Math.abs(level(at((middle + end) / 2)) - a - 0.75 * d) > 0.0004) {
      ramp(emit, level, at, start, middle, first, value, min, depth + 1);
      ramp(emit, level, at, middle, end, value, last, min, depth + 1);
      return;
    }
  }
  emit(start, first, end, last);
}

/** Walk in source-local steps. Always split at jumps and alternating extrema
 * before fitting ramps, so even a fast pulse can never disappear between two
 * equal values. Effect controls are setters sampled in audio time. */
export function controlRamps(points, from, to, target, stepDuration, rate, emit) {
  if (from >= to || !points.length) return;
  const level = target.kind !== 'send' && target.param !== 'vol' ? identity : target.kind === 'channel' ? channelGain : faderToGain;
  const min = 4 / ((rate || 44100) * stepDuration);
  let start = from;
  for (let i = pointIndex(points, from); start < to; i++) {
    const a = points[i], b = points[i + 1];
    const end = b ? Math.min(b.x, to) : to;
    if (end <= start) continue; // stacked points
    if (!a || !b || a.curve === 'hold' || a.y === b.y && !a.window) {
      emit(start, (a ?? b).y);
      start = end;
      continue;
    }
    const at = (x, before = false) => segmentAt(a, b, (x - a.x) / (b.x - a.x), before);
    const span = (stop) => {
      const first = at(start), last = at(stop, true);
      if (first === last) emit(start, first);
      else if (target.kind === 'fx') {
        // Keep live callbacks and offline suspensions bounded even at 10 BPM.
        const count = Math.min(64, Math.max(1, Math.ceil((stop - start) * stepDuration * 40)));
        for (let j = 0; j < count; j++) {
          const x = start + (stop - start) * j / count;
          emit(x, at(x));
        }
      } else if (level === identity && (!a.curve || a.curve === 'linear') && !a.tension) emit(start, first, stop, last);
      else ramp(emit, level, at, start, stop, first, last, min);
      start = stop;
    };
    if (a.curve) for (const x of segmentBreaks(a, b)) {
      if (x >= end) break;
      if (x > start) span(x);
    }
    span(end);
  }
}
