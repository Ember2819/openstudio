/** RIFF chunk headers can occur on either side of the audio payload.
 * Positions refer to the original ArrayBuffer, excluding any pad byte. */
export function* waveChunks(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 12) return;
  const view = new DataView(bytes);
  const word = (at) => view.getUint32(at, true);
  if (word(0) !== 0x46464952 || word(8) !== 0x45564157) return; // RIFF, WAVE
  const end = Math.min(bytes.byteLength, 8 + word(4));
  for (let off = 12; off + 8 <= end;) {
    const size = word(off + 4), start = off + 8;
    if (start + size > end) return;
    yield { type: word(off), start, size, view };
    off = start + size + (size & 1);
  }
}

function encoding({ start, size, view }) {
  if (size < 16) return null;
  const u16 = (i) => view.getUint16(start + i, true);
  const u32 = (i) => view.getUint32(start + i, true);
  const channels = u16(2), rate = u32(4), bytes = u16(12), bits = u16(14);
  if (channels < 1 || channels > 2 || bytes !== channels * bits / 8 || !rate) return null;
  let tag = u16(0);
  if (tag === 0xfffe) {
    // WAVEFORMATEXTENSIBLE. PCM with fewer valid bits is left-aligned.
    // Match the full base GUID, not just the first two bytes of a codec.
    if (size < 40 || u16(16) < 22 || u16(18) > bits || u32(28) !== 0x00100000 ||
        u32(32) !== 0xaa000080 || u32(36) !== 0x719b3800) return null;
    tag = u32(24);
  }
  const sample = sampleReader(view, tag, bits);
  return sample && { channels, rate, bytes, sample };
}

function sampleReader(view, tag, bits) {
  if (tag === 1) {
    switch (bits) {
      case 8: return (i) => (view.getUint8(i) - 128) / 128;
      case 16: return (i) => view.getInt16(i, true) / 32768;
      case 24: return (i) => (view.getUint16(i, true) + view.getInt8(i + 2) * 65536) / 8388608;
      case 32: return (i) => view.getInt32(i, true) / 2147483648;
    }
  }
  if (tag === 3 && (bits === 32 || bits === 64)) {
    const float = bits === 32 ? (i) => view.getFloat32(i, true) : (i) => view.getFloat64(i, true);
    return (i) => {
      const value = Math.fround(float(i));
      return Number.isFinite(value) ? value : 0;
    };
  }
  return null;
}

/** Preserve source frames across edits and reopens on different audio
 * devices. decodeAudioData would resample even a plain PCM file to the
 * rate of the first context to decode it, possibly a low-rate analysis.
 * Return null for other formats so they still use the platform decoder. */
export async function decodeWave(ctx, bytes) {
  let format, audio;
  for (const chunk of waveChunks(bytes)) {
    if (chunk.type === 0x20746d66) format = chunk; // fmt
    if (chunk.type === 0x61746164 && chunk.size) { // data
      if (audio) return null;
      audio = chunk;
    }
  }
  const fmt = format && encoding(format);
  if (!fmt || !audio || audio.size % fmt.bytes) return null;
  const { channels, rate, bytes: stride, sample } = fmt;
  const frames = audio.size / stride;
  let out;
  try { out = ctx.createBuffer(channels, frames, rate); }
  catch (error) {
    if (error.name === 'NotSupportedError') return null;
    throw error;
  }
  const left = out.getChannelData(0);
  const right = channels === 2 ? out.getChannelData(1) : null;
  for (let start = 0; start < frames; start += 262144) {
    if (start) await new Promise((resolve) => setTimeout(resolve, 0));
    const end = Math.min(frames, start + 262144);
    let at = audio.start + start * stride;
    for (let i = start; i < end; i++, at += stride) {
      left[i] = sample(at);
      if (right) right[i] = sample(at + stride / 2);
    }
  }
  return out;
}
