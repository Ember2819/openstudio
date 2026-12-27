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

// Map preview notes and clicks to the same stretched pads and beat gaps as
// the CSS grid. The first visible column can begin with a gap of its own.
export function previewGrid({ first, end, group }, width) {
  const columns = end - first;
  const gapsBefore = (i) => Math.max(0, Math.floor((i - 1) / group));
  const gaps = (i) => (gapsBefore(i) - gapsBefore(first)) * BEAT_GAP;
  const stride = (width + PAD_GAP - gaps(end)) / columns;
  const x = (step) => {
    if (step < first) return 0;
    if (step >= end) return width;
    const i = Math.floor(step);
    return (step - first) * stride + gaps(i + 1);
  };
  const stepAt = (px) => {
    let a = first, b = end;
    while (b - a > 1) {
      const m = Math.floor((a + b) / 2);
      if (px < x(m)) b = m;
      else a = m;
    }
    return a + Math.min(1, Math.max(0, (px - x(a)) / stride));
  };
  // End a note before the following beat gap, even if that gap is outside
  // the rendered block. Adjacent hits must remain visually distinct.
  const right = (step) => step >= end ? width
    : step <= first ? 0 : (step - first) * stride + gaps(Math.ceil(step)) - PAD_GAP;
  return { x, right, stepAt };
}
