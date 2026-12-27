import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPosition, readPosition, formatDuration, overviewStep } from '../src/musicaltime.js';

test('bar and step fields start at one and round-trip short notes and time signatures', () => {
  assert.equal(formatPosition(16, 16), '2:1');
  assert.equal(formatPosition(19, 32), '1:20');
  assert.equal(readPosition(' 10 ', 7), 63);
  assert.equal(readPosition('2:6.75', 6), 11.75);
  for (const bar of [1, 3, 7, 12, 16, 256]) {
    for (const pos of [0, 0.000001, 1 / 240, 3.125, 8.9999999, 104.375, 4002.875, 1234567.987654]) {
      assert.ok(Math.abs(readPosition(formatPosition(pos, bar), bar) - pos) < 0.000001);
    }
  }
  for (const s of ['1:0', '0:1', '-1', '1:17', '3.2', '1:3:4', '2:NaN', '12bars', '9000000000']) {
    assert.ok(Number.isNaN(readPosition(s, 16)), s);
  }
});

test('duration and thumbnail snapping handle minute carries, narrow grids and partial bars', () => {
  assert.equal(formatDuration(59.997), '1:00.00');
  assert.equal(formatDuration(61.235), '1:01.24');
  assert.equal(overviewStep(0.25, 64, 480, 4, 16), 16);
  assert.equal(overviewStep(0.33, 128, 480, 4, 16), 44);
  assert.equal(overviewStep(0.33, 128, 480, 4, 16, true), 42);
  assert.equal(overviewStep(0.33, 512, 480, 4, 16), 176);
  assert.equal(overviewStep(1.1, 127.5, 480, 4, 16), 127.5);
});
