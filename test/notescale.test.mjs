import test from 'node:test';
import assert from 'node:assert/strict';
import { noteScale, stampPitches, pitchDrag, inputPitch } from '../src/notescale.js';
import { noteBounds, snapToScale } from '../src/notetools.js';
import { SCALES } from '../src/agent/music/theory.js';

const scale = { ...noteScale(0, SCALES.major), edit: true };
const pitches = Array.from({ length: 128 }, (_, p) => ({ p }));

test('all keys have bounded nearest pitches matching the batch editor in every scale', () => {
  for (const intervals of Object.values(SCALES)) for (let root = 0; root < 12; root++) {
    const key = noteScale(root, intervals);
    const snap = snapToScale(pitches, root, intervals);
    for (const { p } of pitches) {
      const to = key.nearest[p];
      assert.equal(to, snap[p].p);
      assert.equal(key.tones[key.degree[to]], to);
      assert.equal(Math.abs(p - to), Math.min(...key.tones.map((v) => Math.abs(v - p))));
      assert.ok(to >= 0 && to < 128);
    }
  }
});

test('input snapping applies independently to hardware, typing and onscreen keys and leaves kit mappings alone', () => {
  const k = { ...scale, midi: true };
  const c = { type: 'synth' };
  assert.equal(inputPitch(k, c, 'midi:1:0', 61), 60);
  assert.equal(inputPitch(k, c, 'keyboard', 61), 61);
  assert.equal(inputPitch(k, c, 'piano-roll', 61), 61);
  assert.equal(inputPitch({ ...k, keys: true }, c, 'piano-roll', 61), 60);
  assert.equal(inputPitch({ ...k, typing: true }, c, 'keyboard', 61), 60);
  for (const ch of [{ type: 'sf', bank: 128 }, { type: 'drum' }, { type: 'sampler', slices: [0, 0.5] }]) {
    assert.equal(inputPitch(k, ch, 'midi:1:1', 61), 61);
  }
});

test('a diatonic stamp changes chord quality with the scale degree while fixed stamps keep their intervals', () => {
  assert.deepEqual(stampPitches(61, scale, [], 3), [60, 64, 67]);
  assert.deepEqual(stampPitches(62, scale, [], 4), [62, 65, 69, 72]);
  assert.deepEqual(stampPitches(63, scale, [0, 4, 7]), [62, 66, 69]);
  assert.deepEqual(stampPitches(63, { ...scale, edit: false }, [0, 4, 7]), [63, 67, 70]);
  assert.deepEqual(stampPitches(127, scale, [], 4), [127]);
});

test('pitch dragging moves diatonic groups in degrees and preserves chromatic groups and horizontal timing edits', () => {
  function drag(pitches, start, to, key = scale) {
    const list = pitches.map((p) => ({ p, s: 1, l: 1, v: 1 }));
    const d = pitchDrag(key, list, start, noteBounds(list));
    return pitches.map((p) => d.pitch(p, d.delta(to)));
  }
  assert.deepEqual(drag([60, 64, 67], 60, 62), [62, 65, 69]);
  assert.deepEqual(drag([60, 64, 67], 60, 61), [60, 64, 67]);
  assert.deepEqual(drag([61, 64, 68], 61, 61), [61, 64, 68]);
  assert.deepEqual(drag([61, 64, 68], 61, 63), [62, 65, 69]);
  assert.deepEqual(drag([60, 64, 67], 60, 62, null), [62, 66, 69]);
  for (const group of [[0, 4, 127], [0, 3, 126], [0, 6, 127], [1, 127], [60, 64, 67]]) {
    for (const { p } of pitches) {
      const result = drag(group, group[0], p);
      assert.ok(result.every((n) => n >= 0 && n <= 127));
      assert.equal(new Set(result).size, group.length);
    }
  }
});
