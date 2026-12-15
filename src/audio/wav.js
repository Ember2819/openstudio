/** Encode an AudioBuffer as WAV (ArrayBuffer): 16-bit PCM, or 32-bit float with { float: true } (lossless). */
export function encodeWav(buffer, { float = false } = {}) {
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const bytesPerSample = float ? 4 : 2;
  const dataSize = frames * channels * bytesPerSample;
  const out = new ArrayBuffer(44 + dataSize);
  const v = new DataView(out);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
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
    for (let c = 0; c < channels; c++) {
      if (float) {
        v.setFloat32(off, data[c][i], true);
        off += 4;
        continue;
      }
      const s = Math.max(-1, Math.min(1, data[c][i]));
      v.setInt16(off, Math.min(0x7fff, Math.round(s * 0x8000)), true);
      off += 2;
    }
  }
  return out;
}
