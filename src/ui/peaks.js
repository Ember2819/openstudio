import { clipSourceTime } from '../audio/cliptime.js';

const cache = new WeakMap();
const BIN = 256;

/** Cached envelope of one channel, or all channels folded together. */
export function getPeaks(buffer, channel = null) {
  let sets = cache.get(buffer);
  if (!sets) cache.set(buffer, sets = new Map());
  if (buffer.numberOfChannels === 1) channel = null;
  let p = sets.get(channel);
  if (p) return p;
  const n = Math.ceil(buffer.length / BIN);
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  const first = channel ?? 0, last = channel == null ? buffer.numberOfChannels : channel + 1;
  for (let c = first; c < last; c++) {
    const d = buffer.getChannelData(c);
    for (let b = 0; b < n; b++) {
      let lo = c === first ? Infinity : min[b];
      let hi = c === first ? -Infinity : max[b];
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
  sets.set(channel, p);
  return p;
}

/**
 * Draw only visible columns. Playback reverses the source before trimming,
 * so a reversed offset of zero points to the very end of the recording.
 */
export function drawWaveform(ctx, buffer, clip, x, y, w, h, gw, sd, tempo, level) {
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
    const gain = level ? level(px + 0.5) : 1;
    lo = Math.max(-1, Math.min(1, lo * gain));
    hi = Math.max(-1, Math.min(1, hi * gain));
    ctx.fillRect(x + px, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
  }
}

/** Frame-based drawing for sample editors. Partial bins are measured on the
 * exact boundary, so a single transient cannot appear in adjacent columns. */
export function drawSampleWave(ctx, buffer, width, height, {
  start = 0, end = buffer.length, top = 0, channel = null, reverse = false,
} = {}) {
  if (width <= 0 || end <= start) return;
  const data = channel == null ? Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)) : [buffer.getChannelData(channel)];
  const stride = (end - start) / width;
  const peaks = stride >= BIN ? getPeaks(buffer, channel) : null;
  const amp = height / 2 - 1, mid = top + height / 2;
  const at = (x) => x >= width ? end : start + Math.floor(x * stride);
  for (let x = 0; x < width; x++) {
    const a = at(x), b = Math.min(end, Math.max(a + 1, at(x + 1)));
    const first = reverse ? buffer.length - b : a;
    const last = reverse ? buffer.length - a : b;
    let lo = Infinity, hi = -Infinity;
    let i = first;
    while (i < last) {
      if (peaks && i % BIN === 0 && i + BIN <= last) {
        lo = Math.min(lo, peaks.min[i / BIN]);
        hi = Math.max(hi, peaks.max[i / BIN]);
        i += BIN;
      } else {
        for (const d of data) {
          if (d[i] < lo) lo = d[i];
          if (d[i] > hi) hi = d[i];
        }
        i++;
      }
    }
    lo = Math.max(-1, Math.min(1, lo));
    hi = Math.max(-1, Math.min(1, hi));
    ctx.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
  }
}
