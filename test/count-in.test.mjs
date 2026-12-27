import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call } from './agent-fixture.mjs';
import { captureStart } from '../src/audio/takes.js';

function setup(t) {
  const app = makeApp(), { transport: tr, engine, store } = app;
  const clicks = [];
  engine.click = (time, accent) => clicks.push([+time.toFixed(6), accent]);
  store.project.bpm = 120;
  tr.setRecording(true);
  const at = (time) => { engine.ctx.currentTime = time; tr._tick(); };
  t.after(() => tr.stop());
  return { app, tr, at, clicks, store, ch: store.selectedChannel };
}

test('the count-in follows meter and tempo with no notes or recorded audio until the downbeat', (t) => {
  const { tr, at, clicks, store, ch } = setup(t);
  store.project.timeSig = [3, 8];
  tr.seek(8.125);
  tr.setCountIn(2);
  tr.play();
  assert.equal(tr.countdown, 6);
  assert.deepEqual(captureStart(tr), { t0: 1.55, step0: 8.125, jumps: [] });
  for (let i = 0; i < 6; i++) {
    at(0.05 + 0.25 * i);
    assert.equal(tr.countdown, 6 - i);
    assert.equal(tr.position(), 8.125);
  }
  at(1.54);
  tr.recordNoteOn(ch, 60, 1);
  assert.equal(tr.queue[0].time, 1.55);
  assert.equal(tr.openRecordNotes.size, 0);
  assert.equal(store.undoStack.length, 0);
  assert.deepEqual(clicks, [[0.05, true], [0.3, false], [0.55, false], [0.8, true], [1.05, false], [1.3, false]]);
  at(1.55);
  assert.equal(tr.countdown, 0);
  tr.recordNoteOn(ch, 62, 1);
  at(1.8);
  tr.recordNoteOff(ch, 62);
  assert.equal(store.currentPattern.notes[ch.id][0].l, 2);
  tr.stop();
  tr.setRecording(false);
  tr.play();
  assert.equal(tr.countdown, 0);
  assert.equal(tr.queue[0].time, 1.85);
});

test('stopping, pausing, seeking and disarming during pre-roll cancel the pending start', (t) => {
  const { tr, at, clicks } = setup(t);
  tr.setCountIn(4);
  tr.seek(12.25);
  tr.play();
  tr.pause();
  assert.equal(tr.countdown, 0);
  assert.equal(tr.position(), 12.25);
  tr.play();
  tr.stop();
  assert.equal(tr.timer, null);
  tr.play();
  tr.setRecording(false);
  assert.equal(tr.countdown, 0);
  assert.equal(tr.playing, false);
  tr.setRecording(true);
  tr.play();
  tr.seek(9.5);
  assert.equal(tr.countdown, 0);
  at(0.03);
  assert.equal(tr.position(), 9.5);
  assert.equal(clicks.length, 4);
  tr.toggleCountIn();
  assert.equal(tr.countIn, 0);
  tr.toggleCountIn();
  assert.equal(tr.countIn, 4);
  assert.throws(() => tr.setCountIn(3), RangeError);
});

test('wait starts on the triggering note and never consumes that first chord or shortens it by the lookahead', async (t) => {
  const { app, tr, at, store, clicks, ch } = setup(t);
  tr.setCountIn(1);
  tr.setWaitForInput(true);
  const waiting = await call(app, 'transport', { action: 'play' });
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.countInBars, 0);
  assert.equal(waiting.playing, false);
  assert.equal(tr.timer, null);
  tr.ctx.currentTime = 10;
  tr.recordNoteOn(ch, 60, 0.8);
  tr.recordNoteOn(ch, 62, 0.9);
  assert.equal(tr.state, 'playing');
  assert.equal(tr.queue[0].time, 10);
  at(10.25);
  tr.stop();
  assert.deepEqual(store.currentPattern.notes[ch.id].map((n) => [n.p, n.s, n.l]), [[60, 0, 2], [62, 0, 2]]);
  assert.equal(clicks.length, 0);
  tr.play();
  tr.togglePlay();
  tr.recordNoteOn(ch, 64, 1);
  assert.equal(tr.state, 'stopped');
  tr.setRecording(false);
  tr.play();
  tr.recordNoteOn(ch, 67, 1);
  assert.equal(tr.state, 'playing');
  assert.equal(tr.openRecordNotes.size, 0);
});

test('a delayed device cannot roll the transport until it is ready, or restart a cancelled request', (t) => {
  const { tr, ch } = setup(t);
  let ready = false;
  tr.audioReady = () => ready;
  tr.setRecordAudio(true);
  tr.play();
  assert.equal(tr.state, 'opening');
  tr.audioPrepared();
  assert.equal(tr.playing, false);
  tr.stop();
  ready = true;
  tr.audioPrepared();
  assert.equal(tr.state, 'stopped');
  ready = false;
  tr.setWaitForInput(true);
  tr.play();
  tr.recordNoteOn(ch, 60, 1);
  assert.equal(tr.state, 'opening');
  ready = true;
  tr.audioPrepared();
  assert.equal(tr.state, 'waiting');
  tr.recordNoteOn(ch, 60, 1);
  assert.equal(tr.state, 'playing');
  assert.equal(tr.openRecordNotes.size, 1);
  tr.stop();
  tr.setWaitForInput(false);
  ready = false;
  tr.play();
  tr.setRecordAudio(false);
  assert.equal(tr.state, 'stopped');
  tr.setRecordNotes(false);
  assert.equal(tr.recording, false);
  tr.setRecording(true);
  assert.ok(tr.recordNotes && !tr.recordAudio);
});

test('waiting timestamps the first attack before the clock advances during setup', (t) => {
  const { tr, store, ch } = setup(t);
  tr.setWaitForInput(true);
  tr.play();
  tr.on('change', () => { if (tr.playing) tr.ctx.currentTime += 0.013; });
  tr.recordNoteOn(ch, 63, 0.8);
  assert.equal(store.currentPattern.notes[ch.id][0].s, 0);
});
