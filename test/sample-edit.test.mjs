import test from 'node:test';
import assert from 'node:assert/strict';
import { editSample, nearZero, trimQuiet } from '../src/audio/sampleedit.js';

function createBuffer(numberOfChannels, length, sampleRate = 48000) {
  const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  return { length, numberOfChannels, sampleRate, duration: length / sampleRate, getChannelData: (i) => data[i] };
}
function source(...channels) {
  const buffer = createBuffer(channels.length, channels[0].length);
  channels.forEach((data, i) => buffer.getChannelData(i).set(data));
  return buffer;
}
const edit = (buffer, options) => editSample(buffer, options, { createBuffer });
const samples = (result, c = 0) => Array.from(result.buffer.getChannelData(c));

test('selection boundaries are frame exact, even in reverse, and the shared buffer is immutable', async () => {
  const original = source([0, 0.125, -0.25, 0.5, -1], [1, 0.25, -0.125, 0, 0.5]);
  const result = await edit(original, { start: 1, end: 4, reverse: true, invert: true, channels: 'swap' });
  assert.deepEqual(samples(result), [-0, 0.125, -0.25]);
  assert.deepEqual(samples(result, 1), [-0.5, 0.25, -0.125]);
  assert.equal(result.info.frames, 3);
  assert.equal(result.info.peak, 0.5);
  assert.deepEqual(Array.from(original.getChannelData(0)), [0, 0.125, -0.25, 0.5, -1]);
});

test('silence trimming and snap use both channels, including isolated right-channel peaks', async () => {
  const buffer = source([0, 0, 0.5, 0, 0, 0], [0, -0.25, 0, 0, 1, 0]);
  assert.deepEqual(trimQuiet(buffer), { start: 1, end: 5 });
  assert.deepEqual(trimQuiet(buffer, { start: 2, end: 4 }), { start: 2, end: 3 });
  assert.throws(() => trimQuiet(buffer, { end: 1 }), /No audio/);
  assert.equal(nearZero(buffer, 3), 3);
  assert.equal(nearZero(buffer, 4), 3);
  assert.equal(nearZero(buffer, 6), 6);
  const result = await edit(buffer, { trimDb: -12, channels: 'right' });
  assert.deepEqual(samples(result), [0, 0, 1]);
});

test('mono and side extraction respect phase, and DC removal uses the selected region only', async () => {
  const buffer = source([1, 0.5, -0.5], [1, -0.5, 0.5]);
  assert.deepEqual(samples(await edit(buffer, { channels: 'mono' })), [1, 0, 0]);
  assert.deepEqual(samples(await edit(buffer, { channels: 'side' })), [0, 0.5, -0.5]);
  assert.deepEqual(samples(await edit(buffer, { channels: 'left', end: 2, removeDc: true })), [0.25, -0.25]);
});

test('fades reach zero, normalization preserves stereo balance and gain follows normalization', async () => {
  const buffer = source(Array(5).fill(0.125), Array(5).fill(0.25));
  const result = await edit(buffer, { fadeIn: 3, fadeOut: 3, normalizeDb: 0, gainDb: 20 * Math.log10(0.5) });
  assert.deepEqual(samples(result), [0, 0.125, 0.25, 0.125, 0]);
  assert.deepEqual(samples(result, 1), [0, 0.25, 0.5, 0.25, 0]);
  assert.equal(result.info.peak, 0.5);
  const silence = await edit(source([0, 0, 0]), { normalizeDb: 0, fadeOut: 3, fadeIn: 2 });
  assert.equal(silence.info.peak, 0);
  assert.equal(silence.info.rms, 0);
});

test('invalid ranges reject before allocating audio, long edits can be interrupted mid-pass', async () => {
  const buffer = createBuffer(1, 300000);
  for (const params of [{ end: 0 }, { start: 0.1 }, { start: 8, end: 7 }, { end: 300001 }, { channels: 'side' },
    { end: 2, fadeIn: 3 }, { fadeOut: -1 }, { gainDb: Infinity }, { normalizeDb: 1 }]) {
    await assert.rejects(editSample(buffer, params, { createBuffer() { assert.fail('allocated'); } }), RangeError);
  }
  const controller = new AbortController();
  let progress;
  await assert.rejects(editSample(buffer, {}, { signal: controller.signal, createBuffer, onProgress: (t) => {
    progress = t;
    controller.abort();
  } }), { name: 'AbortError' });
  assert.ok(progress > 0 && progress < 1);
});
