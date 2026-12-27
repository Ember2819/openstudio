import { checkCancelled, encodingProgress, pcmConverter } from './encode.js';

/** Encode an AudioBuffer as WAV (ArrayBuffer): 16/24-bit PCM, or 32-bit float. */
function* wavChunks(buffer, options) {
  const bits = options.bits ?? (options.float ? 32 : 16);
  const float = bits === 32;
  if (float && options.dither) throw new RangeError('Dithering is only available for integer PCM audio.');
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const convert = float ? null : Array.from({ length: channels }, (_, c) => pcmConverter(bits, c, options));
  const bytesPerSample = bits / 8;
  const dataSize = frames * channels * bytesPerSample;
  // RIFF chunks must end on a word boundary even with an odd number of mono 24-bit frames.
  const padded = dataSize + (dataSize % 2);
  if (padded > 0xffffffff - 36) throw new RangeError('WAV files cannot exceed 4 GiB. Export a shorter range.');
  const out = new ArrayBuffer(44 + padded);
  const v = new DataView(out);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + padded, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, float ? 3 : 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, buffer.sampleRate, true);
  v.setUint32(28, buffer.sampleRate * channels * bytesPerSample, true);
  v.setUint16(32, channels * bytesPerSample, true);
  v.setUint16(34, bytesPerSample * 8, true);
  str(36, 'data');
  v.setUint32(40, dataSize, true);
  const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
  let off = 44;
  for (let i = 0; i < frames; i++) {
    if (i > 0 && i % 262144 === 0) yield i / frames;
    for (let c = 0; c < channels; c++) {
      if (float) {
        v.setFloat32(off, data[c][i], true);
        off += 4;
        continue;
      }
      const s = convert[c](data[c][i]);
      v.setInt16(off, s, true);
      if (bits === 24) v.setUint8(off + 2, s >> 16);
      off += bytesPerSample;
    }
  }
  return out;
}

/** Short in-memory recordings use the same writer without yielding to the UI. */
export function encodeWav(buffer, options = {}) {
  const chunks = wavChunks(buffer, options);
  let result;
  do { result = chunks.next(); } while (!result.done);
  return result.value;
}

export async function encodeWavAsync(buffer, options = {}) {
  const { onProgress, signal } = options;
  checkCancelled(signal);
  const chunks = wavChunks(buffer, options);
  for (;;) {
    const part = chunks.next();
    await encodingProgress(part.done ? 1 : part.value, onProgress, signal);
    if (part.done) return part.value;
  }
}
