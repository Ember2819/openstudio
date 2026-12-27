import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsAudio, droppedAudio, droppedId } from '../src/samples.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

function setup() {
  const app = makeApp();
  app.written.set('/a.wav', new ArrayBuffer(32));
  app.written.set('/b.wav', new ArrayBuffer(64));
  app.engine.decodeSample = async () => ({ duration: 1.5 });
  return app;
}

test('import_sample is one undoable library edit and redo restores the decoded buffer', async () => {
  const app = setup();
  const { store } = app;
  const { id } = await call(app, 'import_sample', { path: '/a.wav' });
  const sample = store.samples.get(id);
  assert.equal(store.dirty, true);
  assert.equal(sample.buffer.duration, 1.5);
  assert.ok(store.undo());
  assert.equal(store.samples.size, 0);
  assert.ok(store.redo());
  assert.equal(store.samples.get(id), sample);
});

test('adding a sampler and its sample is one undo step', async () => {
  const app = setup();
  const { store } = app;
  const before = store.serialize();
  const ch = await call(app, 'add_channel', { type: 'sampler', path: '/a.wav' });
  assert.equal(store.samples.get(ch.sampleId).name, 'a.wav');
  assert.ok(store.undo());
  assert.equal(store.serialize(), before);
  assert.ok(store.redo());
  assert.equal(store.samples.get(store.selectedChannel.sampleId).name, 'a.wav');
});

test('failed imports and invalid channel parameters leave no partial sample or dirty project', async () => {
  const app = setup();
  const { store } = app;
  const before = store.serialize();
  assert.match(await callFails(app, 'add_channel', { type: 'sampler', path: '/a.wav', params: { bogus: 1 } }), /bogus/);
  assert.equal(store.samples.size, 0);
  assert.equal(store.serialize(), before);
  assert.equal(store.dirty, false);
  app.engine.decodeSample = async () => { throw new Error('format'); };
  assert.match(await callFails(app, 'import_sample', { path: '/a.wav' }), /decode/i);
  assert.equal(store.serialize(), before);
  assert.equal(store.undoStack.length, 0);
});

test('zone imports are all-or-nothing, including multiple files and range validation', async () => {
  const app = setup();
  const { store } = app;
  const ch = store._addChannel({ type: 'sampler', name: 'A' });
  const before = store.serialize();
  const zone = { path: '/a.wav', root: 62 };
  for (const bad of [{ path: '/missing.wav' }, { path: '/b.wav', root: 64, lo: 66, hi: 63 }]) {
    await callFails(app, 'set_zones', { channel: ch.id, zones: [zone, bad] });
    assert.equal(store.samples.size, 0);
    assert.equal(store.serialize(), before);
    assert.equal(store.dirty, false);
    assert.equal(store.undoStack.length, 0);
  }
  await call(app, 'set_zones', { channel: ch.id, zones: [zone, { path: '/b.wav', root: 68 }] });
  assert.equal(store.samples.size, 2);
  assert.equal(store.channel(ch.id).zones.length, 2);
  assert.ok(store.undo());
  assert.equal(store.serialize(), before);
});

test('an asynchronous import cannot attach samples to a different project', async () => {
  const app = setup();
  app.files.read = async () => { app.store.resetToDefault(); return new ArrayBuffer(32); };
  assert.match(await callFails(app, 'import_sample', { path: '/a.wav' }), /changed/i);
  assert.equal(app.store.samples.size, 0);
  assert.equal(app.store.dirty, false);
});

test('slice_sample with toPattern has a single undo point including the slices', async () => {
  const app = setup();
  const { store } = app;
  const id = store.addSample('Loop', new ArrayBuffer(32));
  store.samples.get(id).buffer = { duration: 2 };
  const ch = store._addChannel({ type: 'sampler', name: 'Loop', sampleId: id });
  const before = store.snapshot();
  await call(app, 'slice_sample', { channel: ch.id, mode: 'equal', count: 4, toPattern: true });
  assert.equal(store.undoStack.length, 1);
  assert.equal(store.currentPattern.notes[ch.id].length, 4);
  assert.ok(store.undo());
  assert.equal(store.snapshot(), before);
});

test('large slice maps stay playable, expose exact positions and restore the original root', async () => {
  const app = setup();
  const { store } = app;
  const id = store.addSample('Loop', new ArrayBuffer(32), { duration: 2 });
  const ch = store._addChannel({ type: 'sampler', name: 'Loop', sampleId: id });
  const slice = { channel: ch.id, mode: 'equal', count: 128, toPattern: true };
  assert.match(await callFails(app, 'slice_sample', { ...slice, root: 'C5' }), /lower root/);
  assert.equal(ch.slices, undefined);
  assert.equal(store.undoStack.length, 0);
  const result = await call(app, 'slice_sample', slice);
  assert.equal(result.root, 0);
  assert.equal(result.slices[1], 1 / 128);
  assert.equal(store.currentPattern.notes[ch.id].at(-1).p, 127);
  const data = await call(app, 'get_project', { detail: 'full' });
  assert.deepEqual(data.channels.find((c) => c.id === ch.id).slices, result.slices);
  await call(app, 'slice_sample', { channel: ch.id, mode: 'clear' });
  assert.equal(ch.rootPitch, 60);
  assert.match(await callFails(app, 'slice_sample', { channel: ch.id, mode: 'set', slices: Array.from({ length: 129 }, (_, i) => i / 129) }), /128/);
});

test('a slice analysis cannot overwrite edits made during decoding', async () => {
  const app = setup();
  const { store } = app;
  const id = store.addSample('Loop', new ArrayBuffer(32));
  const ch = store._addChannel({ type: 'sampler', name: 'Loop', sampleId: id });
  app.engine.ensureSample = async () => {
    ch.slices = [0, 0.5];
    return { duration: 1, sampleRate: 16000, getChannelData: () => new Float32Array(16000) };
  };
  assert.match(await callFails(app, 'slice_sample', { channel: ch.id, mode: 'auto' }), /changed/);
  assert.deepEqual(ch.slices, [0, 0.5]);
  assert.equal(store.undoStack.length, 0);
});

test('desktop audio, project id zero, patterns and file-library drags remain distinct', () => {
  const wav = { name: 'Mic.wav' };
  const dt = { types: ['Files'], files: [wav, { name: 'Piano.mid', type: 'audio/midi' }], getData: () => '' };
  assert.ok(acceptsAudio(dt));
  assert.equal(droppedId(dt, 'sample'), null);
  assert.equal(droppedId(dt, 'pattern'), null);
  assert.deepEqual(droppedAudio(dt), [wav]);
  dt.getData = (kind) => kind === 'text/openstudio-sample' ? '0' : '';
  assert.equal(droppedId(dt, 'pattern'), null);
  assert.deepEqual(droppedAudio(dt), [{ id: 0 }]);
  dt.getData = (kind) => kind === 'text/openstudio-file' ? '/recording.wav' : '';
  assert.deepEqual(droppedAudio(dt, { audioFile: (path) => ({ path }) }), [{ path: '/recording.wav' }]);
});

test('invalid sampler and loop boundaries are refused without changing the project', async () => {
  const app = setup();
  const sampleId = app.store.addSample('test.wav', new ArrayBuffer(8));
  const ch = app.store._addChannel({ type: 'sampler', name: 'Test', sampleId });
  const original = app.store.snapshot();
  for (const params of [{ start: 0.82, end: 0.19 }, { loopStart: 0.5, loopEnd: 0.5 }]) {
    assert.match(await callFails(app, 'update_channel', { channel: ch.id, params }), /before/);
    assert.equal(app.store.snapshot(), original);
    assert.equal(app.store.undoStack.length, 0);
  }
});
