import { clipSourceTime } from '../audio/cliptime.js';

const cache = new WeakMap();
const BIN = 256;

/** Coarse min/max envelope of an AudioBuffer (all channels folded), computed once. */
export function getPeaks(buffer) {
  let p = cache.get(buffer);
  if (p) return p;
  const n = Math.ceil(buffer.length / BIN);
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let b = 0; b < n; b++) {
      let lo = c === 0 ? 1 : min[b];
      let hi = c === 0 ? -1 : max[b];
      const end = Math.min(d.length, (b + 1) * BIN);
      for (let i = b * BIN; i < end; i++) {
        const v = d[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      min[b] = lo;
      max[b] = hi;
    }
  }
  p = { min, max, bins: n, binSeconds: BIN / buffer.sampleRate };
  cache.set(buffer, p);
  return p;
}

/**
 * Draw only visible columns. Playback reverses the source before trimming,
 * so a reversed offset of zero points to the very end of the recording.
 */
export function drawWaveform(ctx, buffer, clip, x, y, w, h, gw, sd, tempo) {
  if (!(w > 0)) return;
  const p = getPeaks(buffer);
  const mid = y + h / 2;
  const amp = h / 2 - 1;
  const from = Math.max(0, Math.floor(-x));
  const to = Math.min(Math.ceil(w), Math.ceil(gw - x));
  const source = (px) => {
    const step = clip.start + Math.min(px / w, 1) * clip.len;
    const time = clipSourceTime(clip, step, sd, tempo);
    return clip.reverse ? buffer.duration - time : time;
  };
  let prev = source(from);
  let channels;
  for (let px = from; px < to; px++) {
    const next = source(px + 1);
    const s0 = Math.min(prev, next), s1 = Math.max(prev, next);
    prev = next;
    if (s0 >= buffer.duration || s1 <= 0) break;
    const i0 = Math.max(0, Math.floor(s0 * buffer.sampleRate));
    const i1 = Math.min(buffer.length, Math.ceil(s1 * buffer.sampleRate));
    let lo = Infinity, hi = -Infinity;
    if (i1 - i0 < BIN) {
      // At fine zoom a coarse peak could cover dozens of columns.
      channels ??= Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      for (const d of channels) for (let i = i0; i < i1; i++) {
        if (d[i] < lo) lo = d[i];
        if (d[i] > hi) hi = d[i];
      }
    } else {
      const b0 = Math.floor(i0 / BIN), b1 = Math.ceil(i1 / BIN);
      for (let b = b0; b < b1; b++) {
        if (p.min[b] < lo) lo = p.min[b];
        if (p.max[b] > hi) hi = p.max[b];
      }
    }
    if (hi < lo) continue;
    ctx.fillRect(x + px, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
  }
}
