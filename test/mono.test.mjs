import assert from 'node:assert/strict';
import test from 'node:test';
import { MonoQueue, scheduleNote } from '../src/audio/mono.js';

function session() {
  const mono = new MonoQueue(), events = [], voices = new Map();
  const engine = {
    mono,
    playNote(ch, pitch, v, at, duration, n) {
      events.push([n.sl ? 'slide' : 'hit', ch.id, pitch, at, duration]);
      if (n.sl) return;
      const voice = voices.get(ch.id) ?? {};
      voices.set(ch.id, voice);
      voice.pitchAbs = pitch;
      voice.noteEnd = at + duration;
      return voice;
    },
    retargetMono(id, voice, pitch, time, glide, end = voice.noteEnd) {
      voice.noteEnd = end;
      events.push(['return', id, pitch, time]);
      voice.pitchAbs = pitch;
    },
  };
  const note = (p, at, duration, clip = 1, id = 1, sl = false) => {
    const ch = { id, type: 'synth', params: { mono: true, glide: 0.1 } };
    scheduleNote(engine, ch, { p, v: 1, sl }, at, duration, clip);
  };
  return { engine, mono, voices, events, note, flush: (t) => mono.flush(engine, t) };
}

test('a swung onset waits for earlier notes from the next step, with slides last at a shared time', () => {
  const { events, note, flush, mono } = session();
  note(60, 1.25, 4, 5);
  note(48, 0, 4, 4);
  note(72, 1.25, 1, 2, 1, true);
  flush(1);
  assert.deepEqual(events, [['hit', 1, 48, 0, 4]]);
  note(55, 1.125, 0.5);
  flush(2);
  assert.deepEqual(events.slice(1), [
    ['hit', 1, 55, 1.125, 2.875],
    ['hit', 1, 60, 1.25, 4],
    ['slide', 1, 72, 1.25, 1],
  ]);
  flush(6);
  assert.equal(events.length, 4);
  assert.equal(mono.held.size, 0);
});

test('overlapping clips and instruments keep independent return pitches, lengths and ownership', () => {
  const { events, voices, note, flush } = session();
  note(62, 0, 5, 21, 2);
  note(79, 1, 2, 11);
  note(70, 0, 4, 10);
  note(83, 2, 0.25, 12);
  note(66, 2, 0.5, 22, 2);
  flush(2.125);
  assert.equal(voices.get(1).noteEnd, 4);
  assert.equal(voices.get(1).clipId, 12);
  assert.equal(voices.get(2).clipId, 22);
  flush(2.375);
  assert.equal(voices.get(1).clipId, 11);
  flush(2.75);
  flush(3.25);
  assert.deepEqual(events.filter(([kind]) => kind === 'return'), [
    ['return', 1, 79, 2.25], ['return', 2, 62, 2.5], ['return', 1, 70, 3],
  ]);
  assert.equal(voices.get(1).clipId, 10);
  assert.equal(voices.get(2).clipId, 21);
});

test('loop cut, clip mute and voice stealing never replay pending notes or pitch returns', () => {
  const { events, voices, engine, mono, note, flush } = session();
  note(50, 0, 8);
  note(55, 1, 2);
  note(60, 2, 1, 4);
  flush(2);
  voices.get(1).cutAt = 1.9;
  mono.cut(engine, new Set([4]), 1.9);
  flush(5);
  assert.equal(events.length, 2);
  note(72, 6, 2);
  mono.clear();
  mono.flush(engine, 8);
  assert.equal(events.length, 2);
});

test('a dense mono passage schedules each return once', () => {
  const { events, note, flush } = session();
  const count = 10000;
  for (let i = 0; i < count; i++) note(48 + i % 24, i, 2 * (count - i));
  flush(count);
  assert.equal(events.length, count);
  flush(Infinity);
  assert.equal(events.length, 2 * count - 1);
  assert.deepEqual(events.at(-1), ['return', 1, 48, 2 * count - 1]);
});

test('muting either side of a legato overlap removes just its own hold', () => {
  for (const id of [1, 2]) {
    const { events, voices, engine, mono, note, flush } = session();
    note(48, 0, 8, 1);
    note(60, 1, 4, 2);
    flush(2);
    mono.cut(engine, new Set([id]), 2);
    assert.equal(voices.get(1).clipId, id === 1 ? 2 : 1);
    assert.equal(voices.get(1).noteEnd, id === 1 ? 5 : 8);
    assert.equal(voices.get(1).pitchAbs, id === 1 ? 60 : 48);
    const before = events.length;
    flush(Infinity);
    assert.equal(events.length, before);
  }
});
