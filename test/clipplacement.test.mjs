import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { checkedPlacement, nudgeClips } from '../src/clipplacement.js';
import { adjacentClip, clipOrder } from '../src/ui/playlistcursor.js';
import { MAX_STEP } from '../src/timeline.js';
import { TempoMap } from '../src/tempo.js';
import { sourceRange } from '../src/audio/cliprange.js';
import { valueToNorm } from '../src/automation.js';

test('clip navigation includes hidden overlaps and skips empty lanes in either direction', () => {
  const list = [
    [124, 3, 2], [0, 6, 16], [1, 0, 8], [1, 8, 2], [2, 6, 2], [2, 6, 2], [0, 0, 1],
  ].map(([track, start, len], i) => ({ track, start, len, id: i + 1 })).sort(clipOrder);
  assert.deepEqual(list.map((c) => c.id), [7, 3, 1, 2, 5, 6, 4]);
  const next = (number, dir) => list[adjacentClip(list, list.findIndex((c) => c.id === number), dir)].id;
  assert.equal(next(2, 1), 3);
  assert.equal(next(2, -1), 2);
  assert.equal(next(5, -1), 3);
  assert.equal(next(6, 1), 1);
  assert.equal(next(1, -1), 5);
  assert.equal(next(1, 1), 1);
  assert.equal(next(4, -1), 2);
});

test('clip placement validates endpoints before touching the shared pattern or automation', () => {
  const s = new Store();
  const a = s.addAutomation({ name: 'Automation', target: { kind: 'tempo' }, len: 18, value: 0.5 });
  const before = s.snapshot();
  const base = { type: 'pattern', source: s.currentPattern.id, track: 124, start: 2.625, len: 8.75, offset: 4.5, mute: true };
  const placed = checkedPlacement(s, base);
  assert.deepEqual(placed, { type: 'pattern', pat: base.source, track: 124, start: 2.625, len: 8.75, offset: 4.5, mute: true });
  const auto = checkedPlacement(s, { ...base, source: a.id, type: 'auto' });
  assert.equal(auto.autoId, a.id);
  assert.ok(!('pat' in auto));
  for (const patch of [{ type: 'audio' }, { type: 'auto' }, { len: 0 }, { len: -1 }, { start: -1 }, { start: MAX_STEP - 2 },
    { track: -1 }, { track: 125 }, { source: 5000 }, { offset: NaN }, { len: Infinity }]) {
    assert.throws(() => checkedPlacement(s, { ...base, ...patch }));
  }
  assert.equal(s.snapshot(), before);
});

test('nudging a mixed selection clamps the group and preserves source frames under a tempo change', () => {
  const store = new Store(), pat = store.currentPattern.id;
  const target = { kind: 'tempo' };
  const auto = store.addAutomation({ name: 'Rise', target, value: valueToNorm(store, target, 76), len: 16 });
  auto.points[1].y = valueToNorm(store, target, 144);
  store.addClip({ type: 'auto', autoId: auto.id, start: 1, len: 16, track: 10 });
  const sampleId = store.addSample('Audio', new ArrayBuffer(8), { duration: 6 });
  const a = store.addClip({ type: 'audio', sampleId, start: 3.5, len: 10.5, offset: 2.5, track: 122, reverse: true });
  const b = store.addClip({ pat, start: 1.5, track: 1, len: 9 });
  const map = new TempoMap(store, 'song'), take = sourceRange(a, map);
  nudgeClips(store, [a, b], -16, -3);
  assert.deepEqual([a.start, a.track, b.start, b.track], [2, 121, 0, 0]);
  nudgeClips(store, [a, b], -1, -1);
  assert.equal(store.undoStack.length, 1, 'blocked movement is no edit');
  nudgeClips(store, [a, b], 8, 10);
  assert.deepEqual([a.start, a.track, b.start, b.track], [10, 124, 8, 3]);
  for (const field of ['from', 'to']) assert.ok(Math.abs(sourceRange(a, map)[field] - take[field]) < 1e-6);
  assert.equal(store.undoStack.length, 2);
});
