// Keep the scroll width of long patterns without mounting every offscreen pad.
// The CSS uses the same minimum pad width, gap and extra space between beats.
export const PAD_WIDTH = 19;
export const PAD_GAP = 3;
export const BEAT_GAP = 7;
const STRIDE = PAD_WIDTH + PAD_GAP;
const BLOCK = 32;

// Width of the first i columns, excluding the beat gap on column i itself.
export function rackOffset(i, group) {
  return i * STRIDE + Math.max(0, Math.floor((i - 1) / group)) * BEAT_GAP;
}

export function rackRange(count, group, left, width) {
  // Let short patterns stretch to fit the rack. For long patterns, buffer one
  // block either side so scrolling a few pixels usually does no work at all.
  if (count <= BLOCK * 4 || width >= rackOffset(count, group)) return { first: 0, end: count };
  const stride = STRIDE + BEAT_GAP / group;
  const block = Math.floor(Math.max(0, left) / (stride * BLOCK));
  const first = Math.min(Math.max(0, count - BLOCK), Math.max(0, (block - 1) * BLOCK));
  const end = Math.min(count, (block + 2 + Math.ceil(width / (stride * BLOCK))) * BLOCK);
  return { first, end };
}
