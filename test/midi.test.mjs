// MIDI input: messages from the native side become notes, and devices that go away let go of their keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initMidi } from '../src/midi.js';
import { Emitter } from '../src/util.js';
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
  assert.deepEqual(calls, [['noteOn', 'midi:a:60', 60, 1], ['noteOff', 'midi:a:60'], ['noteOff', 'midi:a:62'], ['setSustain', true], ['allOff']]);
});

test('a device can be switched off, and unplugging one releases held keys', async () => {
  const { app, calls, emit, play } = await setup();
  assert.deepEqual(app.midi.devices(), [{ id: 'a', name: 'Keys', on: true }]);
  app.midi.toggle('a');
  play(0x90, 60, 100);
  assert.deepEqual(calls, [['allOff']]);
  emit({ type: 'devices', devices: [{ id: 'b', name: 'Pads' }] });
  assert.equal(calls.length, 2);
  assert.deepEqual(app.midi.devices().map((d) => d.id), ['b']);
});

test('a system without MIDI gives a reason instead of failing', async () => {
  const app = Object.assign(new Emitter(), { store: new Store() });
  await initMidi(app, { openMidi: async () => { throw new Error('ALSA is not available'); } });
  assert.equal(app.midi.error, 'ALSA is not available');
  assert.deepEqual(app.midi.devices(), []);
});
