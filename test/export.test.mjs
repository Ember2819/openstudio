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
