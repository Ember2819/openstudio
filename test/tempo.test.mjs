import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { TempoMap } from '../src/tempo.js';
import { valueToNorm, describeTarget, formatTarget } from '../src/automation.js';

function song(bpm = 120) {
  const store = new Store();
  store.project.bpm = bpm;
  store.project.mode = 'song';
  return store;
}

/** A tempo clip from step `start` (length `len`) ramping from bpm a to bpm b. */
function tempoRamp(store, start, len, a, b) {
  const target = { kind: 'tempo' };
  const auto = store.addAutomation({ name: 'Tempo', target, value: valueToNorm(store, target, a), len });
  auto.points[1].y = valueToNorm(store, target, b);
  store.addClip({ type: 'auto', autoId: auto.id, track: 5, start, len });
  store.emit('playlist');
  return auto;
}

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('without tempo automation time is linear in steps', () => {
  const store = song(120);
  const map = new TempoMap(store);
  assert.equal(map.varies, false);
  close(map.timeAt(16), 2); // one bar of 4/4 at 120 BPM
  close(map.stepAt(2), 16);
  store.project.bpm = 60;
  close(map.timeAt(16), 4, 1e-9);
});

test('a tempo clip changes the tempo inside it and holds its last value after it', () => {
  const store = song(120);
  tempoRamp(store, 16, 16, 120, 180);
  const map = new TempoMap(store);
  assert.equal(map.varies, true);
  assert.equal(map.bpm(0), 120, 'before the clip: project tempo');
  close(map.bpm(16), 120);
  close(map.bpm(24), 150);
  close(map.bpm(40), 180, 1e-6); // after the clip: last value
  close(map.timeAt(16), 2);
  // bar 2 is a ramp, so it is shorter than 2 s and longer than 4/3 s
  const bar2 = map.timeAt(32) - map.timeAt(16);
  assert.ok(bar2 < 2 && bar2 > 4 / 3, String(bar2));
  close(map.timeAt(48) - map.timeAt(32), 4 / 3, 1e-6);
  close(map.stepAt(map.timeAt(37.5)), 37.5, 1e-6);
});

test('pattern mode ignores tempo automation; muted clips too', () => {
  const store = song(100);
  tempoRamp(store, 0, 16, 140, 140);
  const map = new TempoMap(store);
  close(map.bpm(4), 140);
  store.project.mode = 'pattern';
  assert.equal(map.bpm(4), 100);
  store.project.mode = 'song';
  store.project.playlist.clips[0].mute = true;
  store.emit('playlist');
  assert.equal(map.bpm(4), 100);
});

test('tempo is a describable automation target', () => {
  const store = song();
  assert.equal(describeTarget(store, { kind: 'tempo' }), 'Tempo');
  assert.equal(formatTarget(store, { kind: 'tempo' }, 128), '128.00 BPM');
});

test('a lookup in a long silent gap does not build one table entry per step', () => {
  const store = song();
  tempoRamp(store, 0, 4, 120, 100);
  tempoRamp(store, 400000, 16, 60, 90);
  const map = new TempoMap(store);
  let reads = 0;
  const dur = map.stepDur.bind(map);
  map.stepDur = (step) => { reads++; return dur(step); };
  const middle = map.timeAt(320000.25);
  close(middle, map.timeAt(4) + (320000.25 - 4) * 0.15);
  close(map.stepAt(middle), 320000.25);
  assert.ok(reads < 1000, 'held tempos should skip over the gap (' + reads + ' evaluations)');
});

test('time and inverse time match stepwise playback for fractional, overlapped, sliced and held tempo clips', () => {
  const store = song(85);
  const a = tempoRamp(store, 3.5, 20, 65, 155);
  a.points.splice(1, 0, { x: 4.5, y: 0.7, curve: 'hold' }, { x: 9, y: 0.1, curve: 'smooth' });
  store.project.playlist.clips[0].offset = 1.25;
  tempoRamp(store, 18.5, 6.5, 200, 50);
  tempoRamp(store, 70.125, 18, 111, 231);
  const map = new TempoMap(store);
  let seconds = 0;
  for (let step = 0; step < 100; step++) {
    const part = seconds + map.stepDur(step) * 0.785;
    close(map.timeAt(step + 0.785), part, 1e-8);
    close(map.stepAt(part), step + 0.785, 1e-8);
    seconds += map.stepDur(step);
  }
});

test('a negative or non-finite position cannot trigger an endless tempo lookup', () => {
  const store = song();
  tempoRamp(store, 0, 4, 120, 100);
  const map = new TempoMap(store);
  close(map.timeAt(-4), -0.5);
  assert.throws(() => map.timeAt(NaN), /finite/i);
  assert.throws(() => map.stepAt(NaN), /finite/i);
});
