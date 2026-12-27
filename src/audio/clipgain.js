// Fades are absolute clip times in seconds. Seeking or resuming a segment
// starts partway along the same envelope. Keep the two linear sections exact.
// Only the product of two overlapping ramps needs intermediate breakpoints.
export function scheduleClipGain(param, time, length, gain, { into = 0, fadeIn = 0, fadeOut = 0 }) {
  const total = into + length;
  const tail = fadeOut > 0 ? fadeOut : Math.min(total / 2, 0.006);
  const gainAt = (x) => {
    const up = fadeIn > 0 ? Math.min(1, x / fadeIn) : 1;
    const down = Math.min(1, Math.max(0, (total - x) / tail));
    return gain * up * down;
  };
  param.setValueAtTime(gainAt(into), time);
  const ramp = (x) => param.linearRampToValueAtTime(gainAt(x), time + (x - into));
  const overlapStart = Math.max(into, total - tail);
  const overlapEnd = Math.min(total, fadeIn);
  if (overlapEnd > into && overlapEnd <= overlapStart) ramp(overlapEnd);
  if (overlapStart > into && overlapStart !== overlapEnd) ramp(overlapStart);
  if (overlapEnd > overlapStart) {
    // The absolute interpolation error is at most 1 / (4 * segments²).
    const segments = Math.min(32, Math.ceil(32 * (overlapEnd - overlapStart) / Math.sqrt(fadeIn * tail)));
    for (let i = 1; i < segments; i++) ramp(overlapStart + (overlapEnd - overlapStart) * i / segments);
    if (overlapEnd < total) ramp(overlapEnd);
  }
  param.linearRampToValueAtTime(0, time + length);
}
