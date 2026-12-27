import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeWave, waveChunks } from '../src/audio/wave-reader.js';
import { encodeWav } from '../src/audio/wav.js';
import { sampleMapping } from '../src/audio/zonemetadata.js';

const ctx = {
  createBuffer(numberOfChannels, length, sampleRate) {
    const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, getChannelData: (c) => data[c] };
  },
};

test('24-bit mono and stereo PCM, 16-bit and float WAVs round trip at the original rate', async () => {
  for (const bits of [16, 24, 32]) {
    for (const channels of [1, 2]) {
      const buf = ctx.createBuffer(channels, 513, 88200);
      const scale = bits === 32 ? 2 ** 24 : 2 ** (bits - 1);
      for (let c = 0; c < channels; c++) {
        const samples = buf.getChannelData(c);
        samples.set([-1, -1 / scale, 0, 1 / scale, 1 - 1 / scale, bits === 32 ? 1.5 : -0.75]);
        samples[512] = c ? 0.5 : -0.5;
      }
      const bytes = encodeWav(buf, { bits });
      const restored = await decodeWave(ctx, bytes);
      assert.equal(restored.sampleRate, 88200);
      assert.equal(restored.numberOfChannels, channels);
      for (let c = 0; c < channels; c++) assert.deepEqual(restored.getChannelData(c), buf.getChannelData(c));
    }
  }
});

function wave(tag, bits, data, extended = false) {
  const chunk = (name, bytes) => {
    const header = Buffer.alloc(8);
    header.write(name);
    header.writeUInt32LE(bytes.length, 4);
    return Buffer.concat([header, bytes, Buffer.alloc(bytes.length & 1)]);
  };
  const fmt = Buffer.alloc(extended ? 40 : 16);
  fmt.writeUInt16LE(extended ? 0xfffe : tag);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(16000, 4);
  fmt.writeUInt32LE(16000 * bits / 8, 8);
  fmt.writeUInt16LE(bits / 8, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extended) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt32LE(4, 20);
    fmt.writeUInt32LE(tag, 24);
    fmt.set(Buffer.from('00001000800000aa00389b71', 'hex'), 28);
  }
  const payload = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('JUNK', Buffer.from([3])),
    chunk('data', data), chunk('inst', Buffer.from([69, 0, 0, 0, 127, 0, 127]))]);
  const riff = chunk('RIFF', payload);
  return riff.buffer.slice(riff.byteOffset, riff.byteOffset + riff.length);
}

test('odd-sized tracking chunks, unsigned PCM, extended 32-bit samples and metadata after data', async () => {
  const data = wave(1, 8, Buffer.from([0, 128, 255]));
  const result = await decodeWave(ctx, data);
  assert.deepEqual([...result.getChannelData(0)], [-1, 0, 127 / 128]);
  assert.deepEqual(sampleMapping({ name: 'Test.wav', data }).zone, { root: 69 });
  const ext = await decodeWave(ctx, wave(1, 32, Buffer.from('0000008000000040ffffffbf', 'hex'), true));
  assert.deepEqual([...ext.getChannelData(0)], [-1, 0.5, -0.5]);
});

test('float samples preserve headroom and prevent invalid input propagating into the graph', async () => {
  const bytes = Buffer.alloc(40);
  [1.5, -3, Infinity, NaN, Number.MAX_VALUE].forEach((v, i) => bytes.writeDoubleLE(v, i * 8));
  const buf = await decodeWave(ctx, wave(3, 64, bytes, true));
  assert.deepEqual([...buf.getChannelData(0)], [1.5, -3, 0, 0, 0]);
});

test('other codecs, malformed chunk sizes and unsupported rates fall back without detaching the input', async () => {
  const data = wave(1, 16, Buffer.alloc(10), true);
  const offset = [...waveChunks(data)][0].start;
  const badGuid = data.slice(0);
  new Uint8Array(badGuid)[offset + 36] ^= 1;
  const overrun = data.slice(0);
  new DataView(overrun).setUint32(offset - 4, 0xffffffff, true);
  for (const bytes of [new ArrayBuffer(2), wave(7, 8, Buffer.alloc(8)), data.slice(0, 52),
    badGuid, overrun, wave(1, 24, Buffer.alloc(4))]) {
    const before = bytes.slice(0);
    assert.equal(await decodeWave(ctx, bytes), null);
    assert.deepEqual(bytes, before);
  }
  const device = { createBuffer() { throw new DOMException('Rate unsupported', 'NotSupportedError'); } };
  assert.equal(await decodeWave(device, data), null);
});

test('both channels and their offsets survive the asynchronous decode boundary', async () => {
  const input = ctx.createBuffer(2, 262151, 96000);
  input.getChannelData(0).set([-1, 0.125], 262143);
  input.getChannelData(1).set([-0.875, 0.75], 262144);
  const buf = await decodeWave(ctx, encodeWav(input, { bits: 24 }));
  for (const c of [0, 1]) assert.deepEqual(buf.getChannelData(c), input.getChannelData(c));
});
