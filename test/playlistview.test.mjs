import test from 'node:test';
import assert from 'node:assert/strict';
import { clipBounds } from '../src/clipedit.js';
import { laneHeight, overviewScale, fitSelection, playlistGrid, MIN_SCALE, MAX_SCALE } from '../src/ui/playlistview.js';

test('short arrangements and four populated tracks fit at laptop sizes', () => {
  for (const [w, h] of [[478, 164], [882, 285], [1400, 560]]) {
    assert.ok(overviewScale(w, 16, 128) * 128 <= w - 13);
    assert.ok(4 * laneHeight(h) <= h - 3);
  }
  assert.equal(laneHeight(4), 36);
  assert.ok(overviewScale(478, 16, 8192) > overviewScale(478, 16, 8192, true));
  assert.equal(overviewScale(478, 16, 2 ** 30, true), MIN_SCALE);
  assert.equal(overviewScale(1600, 3, 2), 18);
  assert.equal(overviewScale(1024, 12, 119), 1010 / 120);
});

test('selection bounds include lengths and the last track, with no argument-count limit', () => {
  assert.equal(clipBounds([]), null);
  const many = Array(160000).fill({ start: 16, track: 97, len: 20 });
  many.push({ start: 2, track: 124, len: 3 });
  const bounds = clipBounds(many);
  assert.deepEqual(bounds, { start: 2, end: 36, top: 97, bottom: 125 });
  const zoom = fitSelection(800, 400, bounds);
  assert.ok(zoom.left < 2 * zoom.scale && zoom.left + 800 > 36 * zoom.scale);
  assert.equal(zoom.row, 32);
  const tiny = fitSelection(800, 400, { start: 0, end: 0.01, top: 0, bottom: 1 });
  assert.deepEqual(tiny, { scale: MAX_SCALE, row: 120, left: 0, y: 0 });
});

test('grid skips subpixel bars in short meters and labels never collide', () => {
  for (const scale of [MIN_SCALE, 0.1, 1, 2, 8, 16, MAX_SCALE]) {
    for (const beat of [1, 2, 4, 8, 16]) for (const beats of [1, 2, 3, 4, 7, 32]) {
      const bar = beat * beats;
      const { interval, major, barLine } = playlistGrid(scale, beat, bar);
      assert.ok(interval * scale >= 6);
      assert.equal(barLine % interval, 0);
      assert.equal(major % barLine, 0);
      assert.equal(major % bar, 0);
      assert.ok(major * scale >= 40);
    }
  }
});
