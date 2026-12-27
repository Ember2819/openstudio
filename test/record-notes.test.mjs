import test from 'node:test';
import assert from 'node:assert/strict';
import { createInput } from '../src/input.js';
import { makeApp } from './agent-fixture.mjs';
import { recordTiming } from '../src/audio/record-notes.js';
import { clipMuted } from '../src/timeline.js';

function record(t, start = 0) {
  const { transport: clock, store, engine } = makeApp();
  t.after(() => clock.stop());
  const ch = store.selectedChannel, pat = store.currentPattern;
  const played = [];
  engine.playNote = (channel, pitch, velocity, time) => played.push({ pitch, time });
  engine.cutPlaylist = () => {};
  store.project.bpm = 120;
  store.project.mode = 'song';
  clock.seek(start);
  clock.recordAudio = false;
  clock.recordNotes = true;
  clock.setRecording(true);
  const move = (elapsed) => {
    engine.ctx.currentTime = 0.05 + elapsed * 0.125;
    clock._tick();
  };
  const press = (p = 60) => clock.recordNoteOn(ch, p, 0.9);
  const release = (p = 60) => clock.recordNoteOff(ch, p);
  const list = () => store.currentPattern.notes[ch.id];
  return { clock, store, ch, pat, played, move, press, release, list };
}

test('input quantize aligns each requested endpoint, or shifts a whole note without touching its duration', () => {
  const q = (mode) => recordTiming(0.72, 1.91, mode, 1);
  assert.deepEqual(q('free'), { start: 0.72, length: 1.91 });
  assert.deepEqual(q('both'), { start: 1, length: 2 });
  assert.deepEqual(q('start'), { start: 1, length: 1.63 });
  assert.deepEqual(q('end'), { start: 0.72, length: 2.28 });
  assert.deepEqual(q('shift'), { start: 1, length: 1.91 });
  assert.deepEqual(q('steps'), { start: 1, length: 1 });
  assert.deepEqual(recordTiming(0.33, 0.67, 'both', 1 / 3), { start: 0.333333, length: 0.666667 });
  assert.deepEqual(recordTiming(0.1, 0.001, 'both', 0.5), { start: 0, length: 0.5 });
});

test('song recording into an empty timeline starts at the transport anchor and plays the whole take', (t) => {
  const { clock, store, pat, move, press, release, list } = record(t, 24.25);
  const before = store.snapshot();
  clock.play();
  move(1.2);
  press();
  move(4.5);
  release();
  move(20.125);
  press(61);
  move(33);
  clock.stop();
  assert.equal(store.currentPattern, pat);
  assert.deepEqual(list().map(({ s, l }) => [s, l]), [[1.2, 3.3], [20.125, 12.875]]);
  const [clip] = store.project.playlist.clips;
  assert.equal(clip.start, 24.25);
  assert.equal(clip.len, 33);
  assert.equal(clip.pat, pat.id);
  assert.equal(store.undoStack.length, 1);
  const after = store.snapshot();
  store.undo();
  assert.equal(store.snapshot(), before);
  store.redo();
  assert.equal(store.snapshot(), after);
});

test('recording away from a muted pattern protects the original, even under track solo', (t) => {
  const { clock, store, ch, pat, move, press, release } = record(t, 6);
  store.addNote(pat, ch.id, { p: 71, v: 1, s: 3, l: 3 });
  store.addClip({ pat: pat.id, start: 0, len: 32, track: 3, mute: true });
  store.project.playlist.tracks[3].solo = true;
  const before = store.snapshot();
  clock.play();
  move(1);
  press();
  move(2.25);
  release();
  clock.stop();
  const clip = store.project.playlist.clips.at(-1);
  assert.equal(clip.start, 6);
  assert.notEqual(clip.track, 3);
  assert.ok(!clipMuted(store.project, clip));
  assert.notEqual(store.currentPattern, pat);
  assert.equal(pat.notes[ch.id].length, 1);
  assert.equal(store.currentPattern.notes[ch.id][0].s, 1);
  store.undo();
  assert.equal(store.snapshot(), before);
});

test('an empty placed pattern expands on its own lane, with the recording grid held until key up', (t) => {
  const { clock, store, pat, move, press, release, list } = record(t, 5);
  const clip = store.addClip({ pat: pat.id, start: 4, len: 4, track: 499 });
  clock.recordGrid = () => 1 / 3;
  clock.play();
  move(1.24);
  press();
  clock.recordGrid = () => 1;
  move(6.24);
  release();
  move(7.2);
  press(63);
  move(9.8);
  clock.stop();
  assert.deepEqual(list().map(({ s, l }) => [s, l]), [[2.333333, 5], [8, 3]]);
  assert.equal(store.project.playlist.clips.length, 1);
  assert.equal(clip.len, 11);
});

test('the monitored stroke is not doubled by forward snapping but repeats on the next pass', (t) => {
  const { clock, store, move, press, release, played, list } = record(t);
  store.project.loop = { start: 0, end: 8 };
  clock.setLoop(true);
  clock.recordGrid = () => 4;
  clock.play();
  move(2.5);
  press();
  move(3);
  release();
  move(4.1);
  assert.equal(list()[0].s, 4);
  assert.equal(played.length, 0);
  move(12.1);
  assert.deepEqual(played.map((v) => v.pitch), [60]);
});

test('the recording undo stops at an intervening edit, and a new session never edits an old held voice', (t) => {
  const { clock, store, move, press, release, list } = record(t);
  clock.play();
  move(0);
  press();
  move(0.5);
  release();
  store.checkpoint();
  store.project.name = 'Retitled';
  move(1);
  press();
  move(3);
  store.undo();
  release();
  assert.equal(list().length, 1);
  assert.equal(store.project.name, 'Retitled');
  store.undo();
  assert.equal(store.project.name, 'Untitled');
  store.undo();
  assert.equal(list(), undefined);
});

test('a sustained overdub does not change the boundaries of an existing repeated clip', (t) => {
  const { clock, store, pat, ch, move, press, release } = record(t);
  store.addNote(pat, ch.id, { p: 72, v: 1, s: 0, l: 1 });
  const clip = store.addClip({ pat: pat.id, start: 0, len: 4, track: 0 });
  clock.play();
  move(3);
  press();
  move(8);
  release();
  assert.equal(clip.len, 4);
  assert.equal(pat.notes[ch.id].at(-1).l, 5);
});

test('recorded note lengths include the sustain pedal, even on a repeated key or a silent channel', (t) => {
  const app = makeApp();
  const { store, engine, transport } = app;
  const input = createInput(app);
  const ch = store.addChannel({ type: 'synth', name: 'Keys' });
  const source = 'midi:keys:0';
  store.project.bpm = 120;
  store.project.mode = 'pattern';
  transport.setRecording(true);
  transport.play();
  t.after(() => transport.stop());
  const at = (steps) => { engine.ctx.currentTime = 0.05 + steps * 0.125; };
  at(1);
  input.noteOn('A', 60, 0.6, source);
  input.setSustain(true, source);
  at(2);
  input.noteOff('A');
  at(3);
  input.noteOn('A', 60, 0.8, source);
  at(4);
  input.setSustain(false, 'midi:keys:1');
  at(5);
  input.setSustain(false, source);
  at(6);
  input.noteOff('A');
  const notes = store.currentPattern.notes[ch.id];
  assert.deepEqual(notes.map(({ s, l }) => [s, l]), [[1, 4], [3, 3]]);
  assert.equal(store.undoStack.length, 2, 'one channel, one performance');
});
