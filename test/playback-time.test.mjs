import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { TempoMap } from '../src/tempo.js';
import { scheduleStep } from '../src/audio/transport.js';
import { valueToNorm } from '../src/automation.js';

function arrangement() {
  const s = new Store();
  s.project.mode = 'song';
  s.project.bpm = 120;
  const target = { kind: 'tempo' };
  const a = s.addAutomation({ name: 'Tempo', target, value: valueToNorm(s, target, 60), len: 8 });
  s.addClip({ type: 'auto', track: 2, autoId: a.id, start: 2, len: 8 });
  const id = s.addSample('loop', new ArrayBuffer(3), { duration: 4 });
  const audio = s.addClip({ type: 'audio', sampleId: id, track: 1, start: 0, len: 6, fadeIn: 3, fadeOut: 1 });
  const tempo = new TempoMap(s);
  return { s, audio, tempo };
}

function scheduled(s, tempo, step, opts = {}) {
  const calls = { audio: [], notes: [] };
  const engine = {
    offline: true, ctx: { currentTime: 0 },
    playAudio(buffer, mixer, time, offset, len, gain, config) { calls.audio.push({ time, offset, len, config, buffer }); },
    playNote(ch, p, v, time, len) { calls.notes.push({ time, len, p }); },
    stretchedBuffer: (sample, speed, warp) => ({ speed, warp }),
  };
  scheduleStep(s, engine, Math.floor(step), 0, tempo.stepDur(step), { first: true, from: step, tempo, ...opts });
  return calls;
}

test('a note and slide crossing tempo changes keep their full musical durations', () => {
  const { s, tempo } = arrangement();
  s.addClip({ pat: s.currentPattern.id, track: 0, start: 0.25, len: 8 });
  s.addNote(s.currentPattern, 1, { p: 60, s: 0.5, l: 3 });
  s.addNote(s.currentPattern, 1, { p: 64, s: 0.5, l: 2, sl: true });
  const { notes } = scheduled(s, tempo, 0.5);
  assert.deepEqual(notes, [{ p: 60, time: 0.03125, len: 0.59375 }, { p: 64, time: 0.03125, len: 0.34375 }]);
});

test('natural audio offsets, fades and lengths use elapsed time, including sliced clips and seeks', () => {
  const { s, tempo, audio } = arrangement();
  const hit = scheduled(s, tempo, 0).audio[0];
  assert.equal(hit.len, 1.25);
  assert.equal(hit.config.fadeIn, 0.5);
  assert.equal(hit.config.fadeOut, 0.25);
  const seek = scheduled(s, tempo, 3.5).audio[0];
  assert.equal(seek.offset, 0.625);
  assert.equal(seek.config.into, 0.625);
  assert.equal(seek.len, 0.625);
  Object.assign(audio, { start: 3, offset: 3, len: 3 });
  const slice = scheduled(s, tempo, 3.5).audio[0];
  assert.equal(slice.offset, 0.625);
  assert.equal(slice.config.into, 0.125);
});

test('resampled loops follow tempo changes at the right time without retriggering or losing the seek position', () => {
  const { s, tempo, audio } = arrangement();
  audio.stretch = { mode: 'resample', bpm: 120 };
  const hit = scheduled(s, tempo, 0).audio[0];
  assert.equal(hit.len, 1.25);
  assert.equal(hit.config.rate, 1);
  assert.deepEqual(hit.config.rates, [{ time: 0.25, rate: 0.5 }]);
  const seek = scheduled(s, tempo, 3.5).audio[0];
  assert.equal(seek.offset, 0.4375);
  assert.equal(seek.config.rate, 0.5);
});

test('pitch-preserving loops use the same tempo landmarks when starting and when seeking', () => {
  const { s, tempo, audio } = arrangement();
  audio.stretch = { mode: 'stretch', bpm: 120 };
  const hit = scheduled(s, tempo, 0).audio[0];
  const seek = scheduled(s, tempo, 3.5).audio[0];
  assert.equal(hit.len, 1.25);
  assert.equal(hit.config.rate, 1);
  assert.equal(hit.buffer.warp.duration, 1.25);
  assert.deepEqual(hit.buffer.warp, seek.buffer.warp);
  assert.equal(seek.offset, 0.625);
});

test('song export respects a fully muted arrangement and isolated stems exclude audio clips', () => {
  const { s, tempo, audio } = arrangement();
  s.addNote(s.currentPattern, 1, { p: 60, s: 0, l: 1 });
  audio.mute = true;
  assert.equal(scheduled(s, tempo, 0).notes.length, 0);
  audio.mute = false;
  s.addClip({ pat: s.currentPattern.id, track: 0, start: 0, len: 16 });
  const isolated = s.renderCopy({ solo: 1 });
  const out = scheduled(isolated, new TempoMap(isolated), 0);
  assert.equal(out.audio.length, 0);
  assert.equal(out.notes.length, 1);
  assert.equal(audio.mute, false);
});
