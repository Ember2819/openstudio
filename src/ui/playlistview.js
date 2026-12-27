import { clamp } from '../util.js';

// Editor zoom is in pixels per sixteenth. The meter can change independently.
export const MIN_SCALE = 1 / 32;
export const MAX_SCALE = 150;

export function laneHeight(height) {
  return clamp(Math.floor((height - 3) / 4), 36, 56);
}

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

/**
 * A short arrangement (including the demo) opens in full. Keep longer songs
 * editable on first open. The explicit fit command can zoom out much farther.
 */
export function overviewScale(width, bar, end, fit = false) {
  const steps = end > 0 ? Math.max(32, 4 * bar, Math.ceil(end / bar) * bar) : Math.max(64, 8 * bar);
  return clamp((width - 14) / steps, fit ? MIN_SCALE : 1.75, 18);
}

export function fitSelection(width, height, bounds) {
  const { start, end, top, bottom } = bounds;
  const scale = clamp((width - 40) / (end - start), MIN_SCALE, MAX_SCALE);
  const row = clamp(Math.floor((height - 6) / (bottom - top)), 32, 120);
  return {
    scale, row,
    left: Math.max(0, (start + end) * scale / 2 - width / 2),
    y: Math.max(0, (top + bottom) * row / 2 - height / 2),
  };
}

// Don't iterate through 30k steps per screen when zoomed out. The tick
// interval always divides the bar or is a power-of-two multiple of it.
export function playlistGrid(scale, beat, bar) {
  const multiple = (px) => 2 ** Math.max(0, Math.ceil(Math.log2(px / (scale * bar))));
  const major = bar * multiple(40);
  const barLine = bar * multiple(6);
  const interval = scale >= 12 ? 1 : beat * scale >= 18 ? beat : barLine;
  return { interval, major, barLine };
}
