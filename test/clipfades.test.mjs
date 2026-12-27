import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { sliceClip } from '../src/clipedit.js';
import { TempoMap } from '../src/tempo.js';
import { valueToNorm } from '../src/automation.js';
import { audioJoins, crossfade, crossfadePair, setFade } from '../src/audio/clipfades.js';
import { clipEnvelope } from '../src/audio/clipgain.js';

function setup() {
  const s = new Store();
  s.project.bpm = 127;
  const id = s.addSample('Take', new ArrayBuffer(16));
  const left = s.addClip({ type: 'audio', track: 1, sampleId: id, start: 3.125, offset: 0.715, len: 17.75, gain: 0.5 });
  return { s, left, all: s.project.playlist.clips };
}

test('repeated cuts through overlapping curves recombine in any playlist order', () => {
  const { s, left, all } = setup();
  setFade(left, 'fadeIn', 13.75, 'smooth', 0.55);
  setFade(left, 'fadeOut', 12, 'equalPower', -0.9);
  const original = { ...left };
  const part2 = sliceClip(s, left, 8.25);
  const part3 = sliceClip(s, part2, 10);
  const part4 = sliceClip(s, part3, 19.25);
  const joins = audioJoins(all.reverse());
  assert.deepEqual(joins.get(left), original);
  for (const part of [part2, part3, part4]) assert.equal(joins.get(part), null);
  for (const c of all) {
    for (let i = 0; i <= 20; i++) {
      const x = i * c.len / 20;
      const before = clipEnvelope(x + c.start - original.start, original.len, original);
      assert.ok(Math.abs(clipEnvelope(x, c.len, c) - before) < 1e-10);
    }
  }
});

test('each piece remains independently editable, routable, mutable and exportable', () => {
  const { s, left, all } = setup();
  const right = sliceClip(s, left, 8.5);
  for (const patch of [
    { offset: right.offset + 0.001 }, { start: right.start + 0.001 }, { track: 0 }, { pitch: 1 },
    { stretch: { mode: 'stretch', bpm: 123 } }, { reverse: true }, { mute: true }, { gain: 0 },
    { fadeIn: 1 }, { sampleId: 33 },
  ]) assert.equal(audioJoins([left, { ...right, ...patch }]).size, 0);
  assert.equal(audioJoins(all, new Set([left.id])).size, 0);
  assert.equal(audioJoins(all, new Set([right.id])).size, 0);
  assert.equal(audioJoins(all, new Set([left.id, right.id])).get(left).len, 17.75);
  left.fadeOut = 0.4;
  assert.equal(audioJoins(all).size, 0, 'a new fade at the cut is audible');
});

test('split phases follow elapsed time through a tempo ramp and survive a project reload', () => {
  const { s, left, all } = setup();
  setFade(left, 'fadeIn', left.len, 'smooth', -0.75);
  const target = { kind: 'tempo' };
  const auto = s.addAutomation({ name: 'Tempo', target, value: valueToNorm(s, target, 72), len: 24 });
  auto.points[1].y = valueToNorm(s, target, 210);
  s.addClip({ type: 'auto', autoId: auto.id, track: 2, start: 0, len: 24 });
  const m = new TempoMap(s, 'song');
  const end = m.timeAt(left.start + left.len);
  const t = m.timeAt(left.start);
  const right = sliceClip(s, left, 10);
  const ratio = (m.timeAt(10) - t) / (end - t);
  assert.deepEqual(left.fadeInRange, [0, ratio]);
  assert.deepEqual(right.fadeInRange, [ratio, 1]);
  const copy = new Store();
  copy.load(s.serialize());
  const clips = copy.project.playlist.clips;
  assert.deepEqual(clips[0].fadeInRange, left.fadeInRange);
  assert.deepEqual(audioJoins(clips).get(clips[0]), audioJoins(all).get(left));
  setFade(right, 'fadeIn', 3);
  assert.equal(right.fadeInRange, undefined);
  assert.equal(audioJoins(all).size, 0);
});

test('loading a damaged envelope drops malformed phase data before scheduling', () => {
  const { s, left } = setup();
  Object.assign(left, { fadeIn: 900, fadeInRange: [0.9, 0.1], fadeInCurve: 'other', fadeInTension: 22,
    fadeOut: -0.1, fadeOutRange: 'hi', fadeOutCurve: 'smooth' });
  s.load(s.serialize());
  const c = s.project.playlist.clips[0];
  assert.equal(c.fadeIn, left.len);
  assert.equal(c.fadeInTension, 1);
  assert.equal(c.fadeInCurve, undefined);
  assert.equal(c.fadeInRange, undefined);
  assert.equal(c.fadeOut, undefined);
  assert.equal(c.fadeOutCurve, undefined);
  assert.ok(Number.isFinite(clipEnvelope(0.3, c.len, c)));
});

test('crossfades keep level or power complementary for every supported bend', () => {
  const left = { type: 'audio', start: 1.25, len: 10.5, fadeIn: 1 };
  const right = { type: 'audio', start: 8, len: 10, fadeOut: 2 };
  const pair = crossfadePair(right, left);
  assert.equal(pair.overlap, 3.75);
  for (const curve of ['linear', 'smooth', 'equalPower']) for (const tension of [-1, -0.7, 0, 0.33, 1]) {
    crossfade(pair, curve, tension);
    assert.equal(left.fadeIn, 1);
    assert.equal(right.fadeOut, 2);
    const power = curve === 'equalPower' ? 2 : 1;
    for (let i = 0; i <= 100; i++) {
      const x = pair.overlap * i / 100;
      const a = clipEnvelope(right.start + x - left.start, left.len, left);
      const b = clipEnvelope(x, right.len, right);
      assert.ok(Math.abs(a ** power + b ** power - 1) < 1e-10);
    }
  }
  for (const b of [{ start: 11.75 }, { start: 1.25 }, { len: 2 }, { type: 'pattern' }]) {
    assert.equal(crossfadePair(left, { ...right, ...b }), null);
  }
});
