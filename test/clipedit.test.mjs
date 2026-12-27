import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { groupClips } from '../src/playlistops.js';
import { MAX_STEP } from '../src/timeline.js';
import { TempoMap } from '../src/tempo.js';
import { trimClip, slipOffset, sliceClip, copyClips, paintStarts, sweptClips } from '../src/clipedit.js';

test('edge trims always leave a positive length, even when the snap grid exceeds the source', () => {
  const s = new Store();
  for (const start of [0, 1.234, 15.5]) for (const len of [0.001, 0.25, 2, 10.5]) {
    const c = { pat: s.currentPattern.id, track: 0, start, len };
    for (const d of [-128, -0.2, 0, 0.2, 128]) {
      const left = trimClip(s, c, 'left', d);
      assert.ok(left.start >= 0 && left.len > 0);
      assert.ok(Math.abs(left.start + left.len - start - len) < 1e-9);
      assert.ok(left.offset >= 0 && left.offset < 16);
      const right = trimClip(s, c, 'right', d);
      assert.equal(right.start, start);
      assert.ok(right.len > 0);
    }
  }
  const c = { type: 'audio', start: 8, offset: 1, len: 10, fadeIn: 9, fadeOut: 9 };
  assert.deepEqual(trimClip(s, c, 'left', -10), { ...c, start: 7, offset: 0, len: 11 });
  assert.deepEqual(trimClip(s, c, 'right', -8), { ...c, len: 2, fadeIn: 2, fadeOut: 2 });
});

test('pattern slip wraps both ways and audio slip stays within the available source', () => {
  const s = new Store();
  const pat = { pat: s.currentPattern.id, len: 2, start: 0, offset: 1 };
  assert.equal(slipOffset(s, pat, 16, null), 1);
  assert.equal(slipOffset(s, pat, -2.5, null), 14.5);
  s.project.bpm = 120;
  const map = new TempoMap(s);
  const id = s.addSample('take', new ArrayBuffer(2), { duration: 2 });
  const c = { type: 'audio', sampleId: id, start: 0, offset: 2, len: 4 };
  assert.equal(slipOffset(s, c, -20, map), 0);
  assert.equal(slipOffset(s, c, 20, map), 12);
  assert.equal(slipOffset(s, { ...c, start: 64 }, 20, map), 12);
  assert.equal(slipOffset(s, { ...c, stretch: { bpm: 60 } }, 20, map), 4);
});

test('fractional cuts retain source offsets and outer fades and never duplicate a cut at the same position', () => {
  const s = new Store();
  const p = s.addClip({ pat: s.currentPattern.id, track: 0, start: 4, offset: 15.5, len: 1 });
  const a = s.addClip({ type: 'audio', track: 1, start: 4, offset: 2, len: 4, fadeIn: 1, fadeOut: 1, reverse: true });
  groupClips(s, [p, a]);
  const right = sliceClip(s, p, 4.75);
  assert.equal(right.group, p.group);
  assert.deepEqual([p.len, right.offset, right.len], [0.75, 0.25, 0.25]);
  assert.equal(sliceClip(s, p, 4.75), null);
  assert.equal(sliceClip(s, right, 4.75), null);
  const b = sliceClip(s, a, 5.25);
  assert.deepEqual([a.fadeIn, a.fadeOut, b.fadeIn, b.fadeOut, b.offset, b.reverse], [1, undefined, undefined, 1, 3.25, true]);
  const auto = s.addClip({ type: 'auto', track: 2, start: 0, offset: 0.75, len: 1 });
  assert.equal(sliceClip(s, auto, 0.125).offset, 0.875);
});

test('copy validation precedes mutation, nested stretch settings and group ids are independent', () => {
  const s = new Store();
  const a = s.addClip({ type: 'audio', track: 0, start: 0, len: 1, stretch: { mode: 'stretch', bpm: 100 } });
  const b = s.addClip({ type: 'audio', track: 1, start: 4, len: 1 });
  groupClips(s, [a, b]);
  const before = s.snapshot();
  assert.throws(() => copyClips(s, [a, b], MAX_STEP - 3));
  assert.throws(() => copyClips(s, [a, b], 0, 124));
  assert.equal(s.snapshot(), before);
  const [x, y] = copyClips(s, [a, b], 1.5, 2);
  assert.equal(x.group, y.group);
  assert.notEqual(x.group, a.group);
  assert.notEqual(x.stretch, a.stretch);
  assert.deepEqual([x.track, y.track, x.start, y.start], [2, 3, 1.5, 5.5]);
});

test('backwards paint skips partially occupied cells without overwriting another lane', () => {
  const clips = [
    { start: 10.25, track: 1, len: 1 }, { start: 4, track: 1, len: 1 }, { start: 0, track: 0, len: 16 },
    { start: 3.75, track: 1, len: 0.125 }, { start: 8, track: 1, len: 0.5 },
  ];
  assert.deepEqual(paintStarts(clips, 1, 8, 2, 4, -8), [0, 6, 12, 14, 16]);
  assert.deepEqual(paintStarts([], 1, MAX_STEP - 4, 2, 0, 3), [MAX_STEP - 4, MAX_STEP - 2]);
});

test('a fast drag across tiny clips only touches clips along the pointer path', () => {
  const clips = Array.from({ length: 40 }, (_, i) => ({ start: i, track: Math.floor(i / 10), len: 0.0625 }));
  clips.push({ start: 2.5, track: 2, len: 2 });
  const from = { step: 0, row: 0 }, to = { step: 40, row: 4 };
  assert.deepEqual(sweptClips(clips, from, to), clips.slice(0, 40));
  assert.deepEqual(sweptClips(clips, to, from), clips.slice(0, 40));
  assert.deepEqual(sweptClips(clips, { step: 10, row: 1.5 }, { step: 14.5, row: 1.5 }), clips.slice(10, 15));
});


test('a single drag cannot accidentally paint millions of clips at low zoom', () => {
  assert.throws(() => paintStarts([], 0, 0, 0.01, 0, 1e8), /shorter range/);
});
