// All boundaries are half-open frame ranges in the decoded source. No edit
// changes an existing AudioBuffer or the bytes saved with other instruments.
import { clamp } from '../util.js';
import { encodingProgress } from './encode.js';

export const CHANNEL_MODES = ['keep', 'swap', 'mono', 'left', 'right', 'side'];

function bounded(v, min, max, what) {
  if (!Number.isFinite(v) || v < min || v > max) throw new RangeError(`${what} must be between ${min} and ${max}.`);
  return v;
}

function frame(value, max, what) {
  if (!Number.isInteger(value)) throw new RangeError(what + ' must be a whole frame.');
  return bounded(value, 0, max, what);
}

const channelsOf = (buffer) => Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));

/** A discontinuity at the edit is more audible than a small offset in
 * time. Prefer a sign change on the loudest channel while minimizing the
 * jump across every channel. The outer boundaries are always available. */
export function nearZero(buffer, at, radius = Math.ceil(buffer.sampleRate * 0.005)) {
  radius = Math.floor(radius);
  const center = clamp(Math.round(at), 0, buffer.length);
  if (!center || center === buffer.length || radius <= 0) return center;
  const channels = channelsOf(buffer);
  let best = center, score = Infinity;
  for (let i = Math.max(1, center - radius); i <= Math.min(buffer.length - 1, center + radius); i++) {
    let peak = 0, edge = 0;
    for (const d of channels) {
      peak = Math.max(peak, Math.abs(d[i]));
      if (d[i] * d[i - 1] > 0) edge = Math.max(edge, Math.min(Math.abs(d[i]), Math.abs(d[i - 1])));
    }
    const cost = peak + edge + Math.abs(i - center) / radius * 0.01;
    if (cost < score) { best = i; score = cost; }
  }
  return best;
}

export function sampleRange(buffer, options = {}) {
  const start = frame(options.start ?? 0, buffer.length, 'First frame');
  const end = frame(options.end ?? buffer.length, buffer.length, 'End frame');
  if (end <= start) throw new RangeError('Select at least one frame of audio.');
  return { start, end };
}

export function trimQuiet(buffer, range, thresholdDb = -60) {
  const { start, end } = sampleRange(buffer, range);
  const level = 10 ** (bounded(thresholdDb, -120, 0, 'Silence threshold') / 20);
  let first = end, last = start;
  for (const data of channelsOf(buffer)) {
    let i = start, j = end;
    while (i < first && Math.abs(data[i]) < level) i++;
    while (j > last && Math.abs(data[j - 1]) < level) j--;
    first = Math.min(first, i);
    last = Math.max(last, j);
  }
  if (last <= first) throw new RangeError('No audio above the silence threshold in this selection.');
  return { start: first, end: last };
}

/** Produce the processed selection in source-rate float audio. The progress
 * checkpoints let a long change be cancelled before publication. */
export async function editSample(buffer, options = {}, { createBuffer, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const { length, sampleRate, numberOfChannels } = buffer;
  if (!Number.isSafeInteger(length) || !length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new RangeError('Invalid audio buffer.');
  if (numberOfChannels !== 1 && numberOfChannels !== 2) throw new RangeError('Select a mono or stereo recording.');
  const mode = options.channels ?? 'keep';
  if (!CHANNEL_MODES.includes(mode) || (numberOfChannels === 1 && mode !== 'keep' && mode !== 'mono')) {
    throw new RangeError('Choose a channel mode available for this source.');
  }
  const range = sampleRange(buffer, options);
  const { start, end } = options.trimDb == null ? range : trimQuiet(buffer, range, options.trimDb);
  const size = end - start;
  const fadeIn = frame(options.fadeIn ?? 0, size, 'Fade-in length');
  const fadeOut = frame(options.fadeOut ?? 0, size, 'Fade-out length');
  const gain = 10 ** (bounded(options.gainDb ?? 0, -96, 24, 'Gain') / 20);
  const target = options.normalizeDb == null ? null : 10 ** (bounded(options.normalizeDb, -96, 0, 'Peak level') / 20);
  const input = channelsOf(buffer);
  const count = ['keep', 'swap'].includes(mode) ? numberOfChannels : 1;
  const output = createBuffer(count, size, sampleRate);
  const channels = channelsOf(output);
  const stride = 262144;
  const progress = (fraction) => encodingProgress(fraction, onProgress, signal);
  const dc = new Float64Array(count);
  for (let c = 0; c < count; c++) {
    const src = input[mode === 'swap' ? 1 - c : mode === 'right' ? 1 : c];
    const mix = numberOfChannels === 2 && (mode === 'mono' || mode === 'side');
    const sign = mode === 'side' ? -1 : 1;
    for (let i = 0; i < size; i++) {
      if (i && i % stride === 0) await progress((c + i / size) / (3 * count));
      const k = options.reverse ? end - 1 - i : start + i;
      const v = mix ? (src[k] + sign * input[1][k]) * 0.5 : src[k];
      if (!Number.isFinite(v)) throw new RangeError('Audio contains non-finite samples.');
      channels[c][i] = v;
      if (options.removeDc) dc[c] += v;
    }
    dc[c] /= size;
  }

  let peak = 0, sum = 0;
  const fade = (i, frames) => i >= frames ? 1 : (1 - Math.cos(Math.PI * i / Math.max(1, frames - 1))) / 2;
  for (let i = 0; i < size; i++) {
    if (i && i % stride === 0) await progress((1 + i / size) / 3);
    const env = fade(i, fadeIn) * fade(size - i - 1, fadeOut);
    for (let c = 0; c < count; c++) {
      const v = (channels[c][i] - dc[c]) * env;
      channels[c][i] = v;
      sum += v * v;
      peak = Math.max(peak, Math.abs(v));
    }
  }
  // One gain for the whole file keeps the stereo image intact.
  const scale = gain * (target == null || !peak ? 1 : target / peak) * (options.invert ? -1 : 1);
  if (scale !== 1) {
    for (let c = 0; c < count; c++) {
      for (let i = 0; i < size; i++) {
        if (i && i % stride === 0) await progress((2 + (c + i / size) / count) / 3);
        channels[c][i] *= scale;
      }
    }
  }
  await progress(1);
  return {
    buffer: output,
    info: {
      start, end, reverse: !!options.reverse, frames: size, sampleRate, seconds: size / sampleRate, channels: count,
      peak: peak * Math.abs(scale), rms: Math.sqrt(sum / (count * size)) * Math.abs(scale),
    },
  };
}
