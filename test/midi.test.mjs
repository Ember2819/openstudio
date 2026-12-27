// MIDI input: messages from the native side become notes, and devices that go away let go of their keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createInput } from '../src/input.js';
import { initMidi } from '../src/midi.js';
import { Emitter } from '../src/util.js';
import { noteScale } from '../src/notescale.js';
import { Store } from '../src/state.js';

async function setup(devices = [{ id: 'a', name: 'Keys' }]) {
  const calls = [];
  const app = Object.assign(new Emitter(), { store: new Store(), controllers: { pending: null, lastMove: 0 } });
  app.input = Object.fromEntries(['noteOn', 'noteOff', 'setSustain', 'allOff'].map((n) => [n, (...args) => calls.push([n, ...args])]));
  let emit;
  await initMidi(app, { openMidi: async (fn) => { emit = fn; return devices; } });
  return { app, calls, emit: (e) => emit(e), play: (...data) => emit({ type: 'message', id: 'a', data }) };
}

test('notes, pedal and panic reach the input', async () => {
  const { calls, play } = await setup();
  play(0x91, 60, 127);
  play(0x91, 60, 0);
  play(0x80, 62, 10);
  play(0xb0, 64, 127);
  play(0xb0, 123, 0);
  play(0xe0, 0, 64); // pitch bend: not handled, not an error
  assert.deepEqual(calls, [['noteOn', 'midi:a:1:60', 60, 1, 'midi:a:1'], ['noteOff', 'midi:a:1:60'], ['noteOff', 'midi:a:0:62'], ['setSustain', true, 'midi:a:0'], ['allOff', 'midi:a:0']]);
});

test('a device can be switched off, and unplugging one releases held keys', async () => {
  const { app, calls, emit, play } = await setup();
  assert.deepEqual(app.midi.devices(), [{ id: 'a', name: 'Keys', on: true }]);
  app.midi.toggle('a');
  play(0x90, 60, 100);
  const release = Array.from({ length: 16 }, (_, i) => ['allOff', `midi:a:${i}`]);
  assert.deepEqual(calls, release);
  emit({ type: 'devices', devices: [{ id: 'b', name: 'Pads' }] });
  assert.deepEqual(calls, [...release, ...release]);
  assert.deepEqual(app.midi.devices().map((d) => d.id), ['b']);
});

test('a system without MIDI gives a reason instead of failing', async () => {
  const app = Object.assign(new Emitter(), { store: new Store() });
  await initMidi(app, { openMidi: async () => { throw new Error('ALSA is not available'); } });
  assert.equal(app.midi.error, 'ALSA is not available');
  assert.deepEqual(app.midi.devices(), []);
});

test('notes and pedals on different MIDI channels do not interfere', async () => {
  const { app, play } = await setup();
  const released = [], lights = [];
  let count = 0;
  app.engine = {
    ctx: { currentTime: 0 }, ensure() {},
    playNote() { const id = ++count; return { release: () => released.push(id) }; },
  };
  app.transport = { recordNoteOn() {}, recordNoteOff() {} };
  app.input = createInput(app);
  app.on('keyboardNote', ({ on }) => lights.push(on));
  play(0x90, 60, 80);
  play(0x91, 60, 100);
  play(0xb0, 64, 127);
  play(0x81, 60, 0);
  assert.deepEqual(released, [2]);
  assert.ok(lights.at(-1));
  play(0x80, 60, 0);
  assert.equal(lights.at(-1), false);
  assert.deepEqual(released, [2]);
  play(0xb1, 64, 0);
  assert.deepEqual(released, [2]);
  play(0xb0, 64, 0);
  assert.deepEqual(released, [2, 1]);
});

test('snapped unisons keep independent recording keys and release the original voices after a scale change', async () => {
  const { app, play } = await setup();
  app.store.selectChannel(app.store.addChannel({ name: 'Keys', type: 'synth' }).id);
  const played = [], released = [], events = [], lights = [];
  app.ui = { noteScale: { ...noteScale(0, [0, 2, 4, 5, 7, 9, 11]), midi: true } };
  app.engine = {
    ctx: { currentTime: 0 }, ensure() {},
    playNote(ch, pitch) {
      const id = played.push(pitch);
      return { release: () => released.push(id) };
    },
  };
  app.transport = {
    recordNoteOn(ch, pitch, velocity, key) { events.push(['on', pitch, key]); },
    recordNoteOff(ch, pitch, key) { events.push(['off', pitch, key]); },
  };
  app.input = createInput(app);
  app.on('keyboardNote', (e) => lights.push(e));
  play(0x90, 60, 100);
  play(0x90, 61, 100);
  app.ui.noteScale = null;
  play(0x80, 61, 0);
  assert.deepEqual(released, [2]);
  assert.equal(lights.at(-1).on, true);
  play(0x80, 60, 0);
  assert.deepEqual(released, [2, 1]);
  assert.deepEqual(lights.at(-1), { pitch: 60, on: false });
  assert.deepEqual(played, [60, 60]);
  assert.deepEqual(events, [
    ['on', 60, 'midi:a:0:60'], ['on', 60, 'midi:a:0:61'], ['off', 60, 'midi:a:0:61'], ['off', 60, 'midi:a:0:60'],
  ]);
});

test('mono returns to held keys in reverse order without re-recording them', async () => {
  const { app, play } = await setup();
  app.store.addChannel({ type: 'synth', name: 'Lead', preset: { mono: true } });
  const notes = [], keys = [];
  const voice = { legato() {}, release() { this.released = true; notes.push('up'); } };
  app.engine = {
    ctx: { currentTime: 0 }, ensure() {},
    playNote(ch, pitch) { notes.push(pitch); return voice; },
    resumeMono(ch, v, pitch) { assert.equal(v, voice); notes.push(pitch); },
  };
  app.transport = {
    recordNoteOn(ch, pitch) { keys.push(pitch); },
    recordNoteOff(ch, pitch) { keys.push(-pitch); },
  };
  app.input = createInput(app);
  play(0x90, 60, 100);
  play(0x90, 64, 100);
  play(0x91, 67, 80);
  play(0x80, 64, 0);
  play(0x81, 67, 0);
  assert.deepEqual(notes, [60, 64, 67, 60]);
  play(0x80, 60, 0);
  assert.deepEqual(notes, [60, 64, 67, 60, 'up']);
  assert.deepEqual(keys, [60, 64, 67, -64, -67, -60]);
});

test('physical mono keys take priority over sustain and each pedal releases only its channel', async () => {
  const { app, play } = await setup();
  app.store.addChannel({ type: 'synth', name: 'Bass', preset: { mono: true } });
  const notes = [];
  const voice = { legato() {}, release() { this.released = true; notes.push('up'); } };
  app.engine = {
    ctx: { currentTime: 0 }, ensure() {},
    playNote(ch, pitch) { notes.push(pitch); return voice; },
    resumeMono(ch, v, pitch) { notes.push(pitch); },
  };
  app.transport = { recordNoteOn() {}, recordNoteOff() {} };
  app.input = createInput(app);
  play(0xb0, 64, 127);
  play(0xb1, 64, 127);
  play(0x90, 36, 80);
  play(0x91, 48, 80);
  play(0x81, 48, 0);
  assert.deepEqual(notes, [36, 48, 36]);
  play(0x80, 36, 0);
  assert.equal(notes.at(-1), 36);
  play(0x92, 55, 80);
  play(0x82, 55, 0);
  assert.deepEqual(notes.slice(-2), [55, 48]);
  play(0xb1, 64, 0);
  assert.equal(notes.at(-1), 36);
  app.input.allOff('midi:a:0');
  assert.equal(notes.at(-1), 'up');
  assert.equal(notes.filter((n) => n === 'up').length, 1);
});
