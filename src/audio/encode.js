import { rng } from '../random.js';

/** Shared by desktop encoders and stem writers. Never return partial audio on cancellation. */
export function checkCancelled(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Export cancelled'), { name: 'AbortError' });
}

export async function encodingProgress(fraction, onProgress, signal) {
  onProgress?.(fraction);
  if (fraction < 1) await new Promise((resolve) => setTimeout(resolve, 0));
  checkCancelled(signal);
}

/** Triangular dither uses two independent uniforms, one LSB peak each way.
 * Separate, repeatable streams per output and channel keep WAV and FLAC
 * identical despite their different interleaving and block sizes. */
export function pcmConverter(bits, channel, { dither = false, ditherSeed = 0 } = {}) {
  if (bits !== 16 && bits !== 24) throw new RangeError('Choose 16 or 24 bits for PCM audio.');
  const scale = 2 ** (bits - 1);
  const next = dither ? rng((ditherSeed * 2 + channel + 1) * 0x9e3779b1).next : null;
  return (sample) => Math.max(-scale, Math.min(scale - 1, Math.round(sample * scale + (next ? next() - next() : 0))));
}
