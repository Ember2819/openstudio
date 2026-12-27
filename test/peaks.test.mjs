import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSampleWave, drawWaveform } from '../src/ui/peaks.js';

function waveform(clip, signal, { tempo = null, x = 0, width = clip.len, viewport = width } = {}) {
  const buffer = {
    numberOfChannels: 1, sampleRate: 1024, duration: 1, length: 1024, getChannelData: () => signal,
  };
  const peaks = [];
  const ctx = { fillRect(x, y, w, h) { if (h > 1) peaks.push(x); } };
  drawWaveform(ctx, buffer, { start: 0, ...clip }, x, 0, width, 100, viewport, 0.125, tempo);
  return peaks;
}

test('a reversed preview trims from the end of the entire recording even when only a slice is visible', () => {
  const data = new Float32Array(1024);
  data[960] = data[700] = 0.9;
  assert.deepEqual(waveform({ len: 3, offset: 1, reverse: true }, data), [1]);
  assert.deepEqual(waveform({ len: 8, reverse: true }, data, { x: -2, viewport: 2 }), [0]);
  assert.deepEqual(waveform({ len: 4, offset: 1 }, data), []);
});

test('natural waveforms follow song tempo and stretched waveforms follow source tempo', () => {
  const data = new Float32Array(1024);
  data[600] = 1;
  const tempo = { timeAt: (step) => step <= 2 ? step / 8 : 0.25 + (step - 2) / 4 };
  assert.deepEqual(waveform({ len: 8 }, data), [4]);
  assert.deepEqual(waveform({ len: 8 }, data, { tempo }), [3]);
  assert.deepEqual(waveform({ len: 7, offset: 1, start: 1 }, data, { tempo }), [2]);
  assert.deepEqual(waveform({ len: 8, stretch: { bpm: 120 } }, data, { tempo }), [4]);
});

test('zoomed waveform uses exact samples and never duplicates peaks at bin boundaries', () => {
  const data = new Float32Array(1024);
  data[256] = 1;
  assert.deepEqual(waveform({ len: 8 }, data, { width: 4 }), [1]);
  assert.deepEqual(waveform({ len: 8 }, data, { width: 256 }), [64]);
});

test('the sample editor shows both channels, partial bins and the final frame at every zoom', () => {
  const data = [new Float32Array(4099), new Float32Array(4099)];
  const buffer = { length: 4099, numberOfChannels: 2, sampleRate: 8000, getChannelData: (i) => data[i] };
  data[0][0] = 1;
  data[1][4098] = -0.75;
  data[1][819] = 0.75;
  function draw(width, options) {
    const cols = [];
    drawSampleWave({ fillRect(x, y, w, h) { if (h > 1 || y !== 50) cols.push(x); } }, buffer, width, 100, options);
    return cols;
  }
  assert.deepEqual(draw(5, {}), [0, 1, 4]);
  assert.deepEqual(draw(5, { channel: 0 }), [0]);
  assert.deepEqual(draw(5, { channel: 1 }), [1, 4]);
  assert.deepEqual(draw(5, { channel: 1, reverse: true }), [0, 4]);
  assert.deepEqual(draw(6, { start: 818, end: 821 }), [2, 3]);
  assert.deepEqual(draw(2, { start: 4097, end: 4099 }), [1]);
});
