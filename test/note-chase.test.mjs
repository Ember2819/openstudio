import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/state.js';
import { TempoMap } from '../src/tempo.js';
import { valueToNorm } from '../src/automation.js';
import { sliceClip } from '../src/clipedit.js';
import { notesAtSeek } from '../src/audio/note-chase.js';
import { scheduleStep } from '../src/audio/transport.js';
import { renderPlan } from '../src/audio/render-plan.js';

function arrangement(mode = 'song') {
  const store = new Store();
  store.project.bpm = 120;
  store.project.mode = mode;
  const channel = store.addChannel({ type: 'sampler', name: 'Keys', sampleId: 77, mixer: 3 });
  const pat = store.currentPattern;
  const note = (s, l, p = 60, options = {}) => store.addNote(pat, channel.id, { p, s, l, v: 0.85, ...options });
  const clip = (start, len, offset = 0, track = 0) => store.addClip({ start, len, track, offset, pat: pat.id });
  const tempo = new TempoMap(store);
  function seek(position, opts = {}) {
    const calls = [];
    const engine = {
      offline: true,
      playNote(ch, pitch, velocity, at, duration, n, elapsed = 0) {
        const voice = { ch, pitch, at, duration, n, elapsed };
        calls.push(voice);
        return voice;
      },
    };
    scheduleStep(store, engine, Math.floor(position), 0, tempo.stepDur(position), { tempo, first: true, from: position, ...opts });
    return calls;
  }
  return { store, tempo, pat, channel, note, clip, seek };
}

test('a cut keeps the original held voice across both pieces and never re-attacks a missing onset', () => {
  const { note, clip, store, channel, seek } = arrangement();
  note(2, 10);
  const left = clip(6, 16);
  const right = sliceClip(store, left, 11);
  const [held] = seek(13);
  assert.equal(held.duration, 0.625);
  assert.equal(held.elapsed, 0.625);
  assert.equal(held.at, 0);
  assert.equal(held.clipId, left.id);
  assert.equal(seek(11).length, 1);
  assert.equal(seek(18).length, 0);
  assert.equal(seek(13, { playHeld: false }).length, 0);
  assert.equal(seek(13, { first: false }).length, 0);
  assert.equal(seek(13, { only: new Set([right.id]) }).length, 0);
  const plan = renderPlan(store, 13, 14, new Set([left.id]));
  assert.deepEqual([...plan.samples], [77]);
  assert.ok(plan.channels.has(channel.id) && plan.tracks.has(3));
  left.mute = true;
  assert.equal(seek(13).length, 0);
  assert.equal(renderPlan(store, 13, 14, new Set([left.id])).channels.size, 0);
});

test('the live onset is evaluated at its original tempo and channel settings, with release at selection end', () => {
  const { store, note, clip, channel, seek } = arrangement();
  note(1.25, 6, 64, { fine: 35, pan: -0.45 });
  clip(0.5, 16);
  const change = (start, target, value) => {
    const a = store.addAutomation({ target, name: 'Tempo', len: 16, value: valueToNorm(store, target, value) });
    store.addClip({ type: 'auto', autoId: a.id, track: 1, start, len: 16 });
  };
  change(2, { kind: 'tempo' }, 60);
  change(3, { kind: 'chparam', id: channel.id, key: 'attack' }, 0.6);
  const [held] = seek(4.5);
  assert.ok(Math.abs(held.elapsed - (0.25 * 0.125 + 2.5 * 0.25)) < 1e-7);
  assert.ok(Math.abs(held.duration - 3.25 * 0.25) < 1e-7);
  assert.equal(held.n.fine, 35);
  assert.equal(held.n.pan, -0.45);
  assert.equal(held.ch.params.attack, channel.params.attack);
  assert.equal(seek(4.5, { until: 0.05 })[0].duration, 0.05);
});

test('a swung onset just behind the cursor still fires exactly once, even on drums with held notes off', () => {
  const { store, pat, note, clip, seek } = arrangement();
  store.project.swing = 0.8;
  store.addNote(pat, store.project.channels[0].id, { p: 47, s: 1.875, l: 3 });
  note(1.875, 3);
  clip(0, 16);
  for (const playHeld of [true, false]) {
    const scheduled = seek(2, { playHeld });
    assert.deepEqual(scheduled.map((e) => e.pitch), [47, 60]);
    for (const v of scheduled) {
      assert.ok(Math.abs(v.at - 0.275 / 8) < 1e-8);
      assert.equal(v.elapsed, 0);
    }
    assert.equal(seek(2, { playHeld, until: 0.01 }).length, 0);
  }
  assert.deepEqual(seek(3).map((v) => v.pitch), [60]);
  assert.equal(seek(3, { playHeld: false }).length, 0);
});

test('a very long repeated pattern jumps directly to its latest sounding instance', () => {
  const { store, channel, note, clip, seek } = arrangement();
  note(2.5, 3.25);
  note(2.25, 6, 71, { m: true });
  clip(3.5, 2e9, 18);
  const position = 16e7 + 5.5;
  assert.deepEqual(seek(position).map((e) => [e.elapsed, e.duration]), [[1.5 / 8, 1.75 / 8]]);
  channel.mute = true;
  assert.equal(seek(position).length, 0);
  channel.mute = false;
  store.project.playlist.tracks[1].solo = true;
  assert.equal(seek(position).length, 0);
  store.project.mode = 'pattern';
  assert.deepEqual(seek(16e7 + 3.5).map((e) => e.elapsed), [0.125]);
});

test('an active slide resumes after its held notes, even if its pitch has already settled', () => {
  const { clip, note, seek } = arrangement();
  clip(0, 16);
  note(2, 10);
  note(1, 2, 48, { sl: true });
  note(2, 10, 64);
  note(3, 2, 67, { sl: true });
  for (const pos of [3.5, 7.5]) {
    const calls = seek(pos);
    assert.deepEqual(calls.map((v) => v.pitch), [60, 64, 67]);
    assert.equal(calls.at(-1).duration, 0.25);
    assert.equal(calls.at(-1).elapsed, (pos - 3) / 8);
  }
});

test('direct lookups agree with an uninterrupted timeline across offsets, tempo, swing, mutes and repeats', () => {
  const { note, clip, store, tempo } = arrangement();
  store.project.swing = 0.6;
  for (let i = 0; i < 30; i++) note((i * 3.25) % 14, (i % 6 + 1) / 4, 40 + i, { m: !(i % 7) });
  clip(0.25, 80.5, 5.75);
  clip(3.5, 25.25, 0.75, 1);
  clip(10, 45, 12, 2).mute = true;
  const target = { kind: 'tempo' };
  const a = store.addAutomation({ name: 'Tempo', target, value: valueToNorm(store, target, 60), len: 30 });
  a.points = [0, 1, 5, 9, 23].map((x, i) => ({ x, y: valueToNorm(store, target, [45, 300, 115, 65, 190][i]) }));
  store.addClip({ type: 'auto', autoId: a.id, track: 3, start: 4, len: 30 });
  const played = [];
  const engine = { playNote(ch, p, v, at, dur) { played.push({ p, at, end: at + dur }); } };
  for (let i = 0; i < 84; i++) scheduleStep(store, engine, i, tempo.timeAt(i), tempo.stepDur(i), { tempo });
  const sorted = (list) => list.map(({ p, end }) => p + '/' + end.toFixed(6)).sort();
  for (let i = 1; i < 168; i++) {
    const pos = i / 2, time = tempo.timeAt(pos);
    const hits = notesAtSeek(store, pos, tempo.stepDur(pos), tempo);
    const now = hits.filter((e) => e.delay < -1e-9).map((e) => ({ p: e.n.p, end: time + e.delay + e.duration }));
    assert.deepEqual(sorted(now), sorted(played.filter((p) => p.at < time - 1e-9 && p.end > time + 1e-9)), 'step ' + pos);
  }
});
