import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeMp3 } from '../src/audio/mp3.js';
import { encodeFlac } from '../src/audio/flac.js';
import * as wav from '../src/audio/wav.js';

function buffer(length) {
  const left = new Float32Array(length);
  left[0] = 1; left[length - 1] = -1;
  return { length, numberOfChannels: 2, sampleRate: 44100, getChannelData: () => left };
}

for (const [name, encode] of [['MP3', encodeMp3], ['FLAC', encodeFlac], ['WAV', (...args) => wav.encodeWavAsync(...args)]]) {
  test(name + ' honors cancellation before allocating or reading samples', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(encode({ ...buffer(1), getChannelData() { throw new Error('read sample'); } }, { signal: ctl.signal }), { name: 'AbortError' });
  });
  test(name + ' stops during encoding without publishing a completed result', async () => {
    const ctl = new AbortController();
    const progress = [];
    const onProgress = (f) => {
      progress.push(f);
      if (f > 0 && f < 1) ctl.abort();
    };
    await assert.rejects(encode(buffer(1100000), { signal: ctl.signal, onProgress }), { name: 'AbortError' });
    assert.ok(progress.at(-1) > 0 && progress.at(-1) < 1);
  });
}

test('the cancellable WAV writer makes the same float and 16-bit files across chunk boundaries', async () => {
  const b = buffer(551287);
  for (const float of [false, true]) {
    const progress = [];
    const out = await wav.encodeWavAsync(b, { float, onProgress: (f) => progress.push(f) });
    assert.deepEqual(out, wav.encodeWav(b, { float }));
    assert.equal(progress.at(-1), 1);
    assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
  }
});

test('stem names keep their track number, stay distinct and fit even with long Unicode names', async () => {
  const { Store } = await import('../src/state.js');
  const { stemName } = await import('../src/audio/stem-export.js');
  const { project } = new Store();
  assert.equal(stemName(project, 0), 'Untitled - Master.wav');
  assert.equal(stemName(project, 1), 'Untitled - 01 Insert 1.wav');
  project.name = '../' + '🎹'.repeat(150);
  for (const track of project.mixer) track.name = ':?' + '低音'.repeat(80);
  const names = project.mixer.map((_, i) => stemName(project, i));
  assert.equal(new Set(names).size, project.mixer.length);
  assert.ok(names.every((name) => Buffer.byteLength(name) <= 255 && [...name].length <= 120 && !/[\\/:?]/.test(name) && !name.startsWith('.')));
});

test('the multi-channel working set adapts to sample rate and duration', async () => {
  const { stemsPerPass } = await import('../src/audio/render.js');
  assert.equal(stemsPerPass(8), 15);
  assert.ok(stemsPerPass(240) < 15 && stemsPerPass(240) > 1);
  assert.equal(stemsPerPass(900, 96000), 1);
});

test('24-bit PCM saturates, keeps the low byte and pads the file outside the data chunk', async () => {
  const src = Float32Array.of(-2, -1 / 8388608, 0, 1 / 8388608, 1);
  const b = { numberOfChannels: 1, length: src.length, sampleRate: 96000, getChannelData: () => src };
  const out = Buffer.from(await wav.encodeWavAsync(b, { bits: 24 }));
  assert.equal(out.length, 60);
  assert.equal(out.readUInt32LE(4), out.length - 8);
  assert.equal(out.readUInt16LE(20), 1);
  assert.equal(out.readUInt32LE(28), 288000);
  assert.equal(out.readUInt16LE(32), 3);
  assert.equal(out.readUInt16LE(34), 24);
  assert.equal(out.readUInt32LE(40), 15);
  assert.deepEqual(Array.from(src, (_, i) => out.readIntLE(44 + 3 * i, 3)), [-8388608, -1, 0, 1, 8388607]);
  assert.equal(out.at(-1), 0);
});

test('dither is optional, stereo, repeatable and separately seeded for each stem', () => {
  const b = buffer(5000);
  const write = (ditherSeed) => Buffer.from(wav.encodeWav(b, { dither: true, ditherSeed }));
  const d = write(0);
  assert.deepEqual(d, write(0));
  assert.notDeepEqual(d, write(1));
  assert.notDeepEqual(d, Buffer.from(wav.encodeWav(b)));
  const diff = new Set();
  for (let i = 1; i < b.length - 1; i++) {
    const l = d.readInt16LE(44 + i * 4), r = d.readInt16LE(46 + i * 4);
    assert.ok(Math.abs(l) <= 1 && Math.abs(r) <= 1);
    diff.add(l - r);
  }
  assert.equal(diff.size, 5);
  assert.throws(() => wav.encodeWav(b, { bits: 32, dither: true }), /Dither/);
  assert.throws(() => wav.encodeWav(b, { bits: 20 }), /16 or 24/);
});

test('explicit 32-bit WAV keeps floating-point samples above full scale', async () => {
  const b = { ...buffer(1), getChannelData: () => Float32Array.of(-1.25) };
  const out = await wav.encodeWavAsync(b, { bits: 32 });
  assert.deepEqual(out, wav.encodeWav(b, { float: true }));
  assert.equal(new DataView(out).getFloat32(44, true), -1.25);
  await assert.rejects(encodeFlac(b, { bits: 32 }), /16 or 24/);
});
