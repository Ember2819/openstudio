import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './agent-fixture.mjs';
import { captureStart, captureSeek, captureSpan, takeRanges, splitTake } from '../src/audio/takes.js';

function armed() {
  const app = makeApp(), { transport: t, store: s } = app;
  s.project.mode = 'song';
  s.project.bpm = 120;
  s.addClip({ pat: s.currentPattern.id, start: 0, track: 0, len: 16 });
  t.recordNotes = false;
  t.recordAudio = true;
  t.setRecording(true);
  return app;
}

test('a linear recording runs past the last clip, and can start after it', () => {
  const { transport: t } = armed();
  try {
    t.seek(15);
    t.play();
    t.ctx.currentTime = 1.05;
    t._tick();
    assert.equal(t.position(), 23);
    t.stop();
    t.seek(32.5);
    t.play();
    assert.equal(t.queue[0].step, 32.5);
    t.stop();
    t.setRecording(false);
    t.play();
    assert.equal(t.queue[0].step, 0, 'normal playback still wraps at the song end');
  } finally { t.stop(); }
});

test('capturing sees short loops already in the initial scheduler lookahead exactly once', () => {
  const { transport: t, store: s } = armed();
  s.project.loop = { start: 3, end: 3.25 };
  t.setLoop(true);
  t.seek(3);
  try {
    t.play();
    const take = captureStart(t);
    assert.equal(take.step0, 3);
    t.on('recordSpan', (q) => captureSpan(take, q));
    t.ctx.currentTime = 0.2;
    t._tick();
    const parts = takeRanges(6000, 48000, take.t0, take.step0, take.jumps);
    assert.deepEqual(parts.map((p) => p.from), [0, 1500, 3000, 4500]);
    assert.deepEqual(parts.map((p) => p.mute), [true, true, true, false]);
    assert.ok(parts.every((p) => p.step === 3 && p.to - p.from === 1500));
  } finally { t.stop(); }
});

test('a seek discards scheduled wraps and excludes the lead-in for the new clock', () => {
  const { transport: t, store: s } = armed();
  s.project.loop = { start: 0, end: 1 };
  t.setLoop(true);
  try {
    t.play();
    const take = captureStart(t);
    t.on('recordSpan', (q) => captureSpan(take, q));
    t.on('seek', ({ time }) => captureSeek(take, time));
    t.ctx.currentTime = 0.1;
    t._tick();
    assert.equal(take.jumps.length, 1);
    t.setLoop(false);
    t.seek(33.5);
    t._tick();
    const parts = takeRanges(12000, 48000, take.t0, take.step0, take.jumps);
    assert.deepEqual(parts.map((p) => [p.from, p.to, p.step, p.mute]), [[0, 2400, 0, false], [3840, 12000, 33.5, false]]);
    assert.notEqual(parts[0].group, parts[1].group);
  } finally { t.stop(); }
});

test('the pickup before a fractional loop stays audible and a stop fragment does not mute a full pass', () => {
  const take = { t0: 1, step0: 0, jumps: [] };
  captureSpan(take, { time: 1.25, step: 2, to: 3, dur: 0.125, loopStart: 2.5 });
  const ranges = (frames) => takeRanges(frames, 48000, take.t0, take.step0, take.jumps);
  assert.equal(ranges(20000).length, 1);
  captureSpan(take, { time: 2.3125, step: 2.5, to: 3, dur: 0.125, loopStart: 2.5, jump: true, wrapped: true });
  assert.deepEqual(ranges(63040).map((p) => [p.step, p.mute, p.group]), [[0, false, 1], [2.5, false, 2], [2.5, true, 2]]);
  assert.deepEqual(ranges(75000).map((p) => [p.step, p.mute, p.group]), [[0, false, 1], [2.5, true, 2], [2.5, false, 2]]);
});

test('a short take keeps its exact starting step and both channels across undo and redo', () => {
  const { store: s, actions } = armed();
  const data = Float32Array.from({ length: 240 }, (_, k) => k * 0.001);
  const buffer = { length: data.length, sampleRate: 48000, duration: 0.005, numberOfChannels: 2, getChannelData: () => data };
  const parts = splitTake(buffer, 1, 4.123456, []);
  const [c] = actions.addAudioTakes(parts);
  assert.equal(c.start, 4.123456);
  assert.equal(c.len, 0.04);
  assert.equal(c.mute, false);
  s.undo();
  assert.equal(s.samples.size, 0);
  s.redo();
  assert.equal(s.samples.get(c.sampleId).buffer, buffer);
});
