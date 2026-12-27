import { clamp } from '../util.js';

export const MAX_CLIP_GAIN = 10 ** (36 / 20);

export function clipGain(db) {
  return db <= -96 ? 0 : Math.min(MAX_CLIP_GAIN, 10 ** (db / 20));
}

/** One side of a fade, measured from the outside edge toward the interior. */
export function fadeValue(progress, curve, tension, range) {
  let x = clamp(progress, 0, 1);
  if (range) x = range[0] + x * (range[1] - range[0]);
  if (tension) {
    const bend = 2 ** (3 * tension);
    x = (x * bend) / (1 + x * (bend - 1));
  }
  if (curve === 'smooth') return x * x * (3 - 2 * x);
  if (curve === 'equalPower') return Math.sin(x * Math.PI / 2);
  return x;
}

/** Multiplicative fades. Inputs must all use the same units (seconds for playback). */
export function clipEnvelope(x, total, c) {
  const up = c.fadeIn > 0 ? fadeValue(x / c.fadeIn, c.fadeInCurve, c.fadeInTension, c.fadeInRange) : 1;
  const down = c.fadeOut > 0 ? fadeValue((total - x) / c.fadeOut, c.fadeOutCurve, c.fadeOutTension, c.fadeOutRange) : 1;
  return up * down;
}

// Seeking resumes the absolute envelope. Place breakpoints only where a
// linear ramp would have audible error. Testing both quarters catches smooth
// S curves whose midpoint lies exactly on the chord between the two ends.
export function scheduleClipGain(param, time, length, gain, options) {
  const { into = 0, fadeIn = 0, fadeOut = 0, fadeOutRange } = options;
  const total = into + length;
  const guard = !fadeOut || fadeOutRange?.[0] > 0 ? Math.min(total / 2, 0.006) : 0;
  const level = (x) => clipEnvelope(x, total, options) * (guard ? clamp((total - x) / guard, 0, 1) : 1);
  const start = level(into);
  param.setValueAtTime(gain * start, time);

  function ramp(a, first, b, last, depth) {
    if (depth < 9) {
      const mid = (a + b) / 2;
      const value = level(mid);
      const tolerance = 1 / 5000;
      if (Math.abs(value - (first + last) / 2) > tolerance ||
          Math.abs(level((a + mid) / 2) - (3 * first + last) / 4) > tolerance ||
          Math.abs(level((mid + b) / 2) - (first + 3 * last) / 4) > tolerance) {
        ramp(a, first, mid, value, depth + 1);
        ramp(mid, value, b, last, depth + 1);
        return;
      }
    }
    param.linearRampToValueAtTime(gain * last, time + (b === total ? length : b - into));
  }

  let at = into, value = start;
  for (const x of [fadeIn, total - fadeOut, total - guard].sort((a, b) => a - b)) {
    if (x <= at || x >= total) continue;
    const next = level(x);
    ramp(at, value, x, next, 0);
    value = next;
    at = x;
  }
  ramp(at, value, total, 0, 0);
}
