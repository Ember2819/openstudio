import test from 'node:test';
import assert from 'node:assert/strict';
import { openSampleCopy } from '../src/samplecopy.js';
import { makeLayer } from '../src/audio/pads.js';
import { call, callFails, makeApp } from './agent-fixture.mjs';

function setup() {
  const app = makeApp();
  const { store } = app;
  app.engine.ctx.createBuffer = (numberOfChannels, length, sampleRate) => {
    const planes = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, duration: length / sampleRate, getChannelData: (i) => planes[i] };
  };
  store.project.bpm = 120;
  const b = app.engine.ctx.createBuffer(2, 8000, 8000);
  b.getChannelData(0).fill(0.5, 100, 4000);
  b.getChannelData(1).fill(-0.25, 2000, 7000);
  const sample = store.addSample('Hit.wav', new ArrayBuffer(1), b);
  const sampler = store._addChannel({ type: 'sampler', name: 'Shared', sampleId: sample });
  const kit = store._addChannel({ type: 'pads', name: 'Beats' });
  kit.pads[1].layers.push(makeLayer({ sampleId: sample, reverse: true, start: 0.1, end: 0.5 }));
  const clip = store.addClip({ type: 'audio', track: 0, start: 3, sampleId: sample, offset: 2, len: 3, reverse: true, fadeIn: 2 });
  return { app, store, sample, sampler, kit, clip };
}

test('a measured preview does not touch history, a new sampler publishes a float WAV and undoes once', async () => {
  const { app, store, sample } = setup();
  const before = store.snapshot(), history = store.undoStack.length;
  const args = { sample, destination: 'newSampler', channels: 'mono', trimDb: -60, normalizeDb: 0, fadeIn: 15, reverse: true };
  const preview = await call(app, 'edit_sample', { ...args, dryRun: true });
  assert.equal(preview.frames, 6900);
  assert.equal(preview.peak, 1);
  assert.equal(preview.channels, 1);
  assert.equal(preview.source.frames, 8000);
  assert.equal(store.snapshot(), before);
  assert.equal(store.samples.size, 1);
  assert.equal(store.undoStack.length, history);
  const done = await call(app, 'edit_sample', { ...args, name: 'Edited', expectedRevision: preview.revision });
  assert.equal(done.frames, preview.frames);
  assert.equal(store.samples.get(done.sample).name, 'Edited.wav');
  assert.equal(store.selectedChannel.sampleId, done.sample);
  const view = new DataView(store.samples.get(done.sample).data);
  assert.equal(view.getUint16(20, true), 3);
  assert.equal(view.getUint16(34, true), 32);
  assert.equal(view.byteLength, 44 + done.frames * 4);
  assert.notEqual(done.revision, preview.revision);
  assert.match(await callFails(app, 'edit_sample', { ...args, expectedRevision: preview.revision }), /revision mismatch/);
  assert.ok(store.undo());
  assert.equal(store.samples.size, 1);
  assert.equal(store.snapshot(), before);
});

test('one layer or clip can point at a processed copy without changing the shared sample', async () => {
  const { app, store, sample, kit, sampler, clip } = setup();
  const target = { kind: 'layer', channel: kit.id, index: 1, layer: 1 };
  const copy = await openSampleCopy(app, sample, target);
  assert.deepEqual(copy.initial, { start: 4000, end: 7200, reverse: true });
  const edit = await call(app, 'edit_sample', { sample, ...copy.initial, destination: 'layer', channel: kit.id, pad: 'A2', layer: 2 });
  assert.equal(kit.pads[1].layers[0].voice, 'rim');
  assert.deepEqual(kit.pads[1].layers[1], makeLayer({ sampleId: edit.sample }));
  assert.equal(store.samples.get(edit.sample).buffer.getChannelData(1)[300], -0.25);
  assert.equal(sampler.sampleId, sample);
  const file = await openSampleCopy(app, sample, { kind: 'clip', clip: clip.id });
  assert.deepEqual(file.initial, { start: 3000, end: 6000, reverse: true });
  const done = await call(app, 'edit_sample', { sample, start: 3000, end: 4000, destination: 'clip', clip: clip.id });
  assert.equal(clip.sampleId, done.sample);
  assert.equal(clip.offset, 0);
  assert.equal(clip.reverse, undefined);
  assert.equal(clip.len, 1);
  assert.equal(clip.fadeIn, 1);
  assert.equal(store.samples.size, 3);
});

test('editing a sampler bakes the trim once and remaps the loop inside the copy', async () => {
  const { app, sample, sampler } = setup();
  const target = { kind: 'sampler', channel: sampler.id };
  Object.assign(sampler.params, { start: 0.25, end: 0.75, reverse: true, loop: true, loopStart: 0.4, loopEnd: 0.7 });
  const copy = await openSampleCopy(app, sample, target);
  await copy.publish(await copy.render(copy.initial));
  assert.notEqual(sampler.sampleId, sample);
  assert.equal(sampler.params.reverse, false);
  assert.equal(sampler.params.start, 0);
  assert.equal(sampler.params.end, 1);
  assert.ok(Math.abs(sampler.params.loopStart - 0.3) < 1e-8);
  assert.ok(Math.abs(sampler.params.loopEnd - 0.9) < 1e-8);
});

test('a stale edit, mismatched target or cancellation never publishes sample data', async () => {
  const { app, sample, store, sampler } = setup();
  const copy = await openSampleCopy(app, sample);
  const result = await copy.render({});
  const abort = new AbortController();
  await assert.rejects(copy.publish(result, undefined, undefined, { signal: abort.signal, onProgress: () => abort.abort() }), { name: 'AbortError' });
  sampler.params.pitch += 1;
  await assert.rejects(copy.publish(result), /project changed/);
  for (const args of [{ destination: 'layer', channel: sampler.id, pad: 'A1', layer: 1 }, { destination: 'clip', clip: 123456 },
    { destination: 'sampler' }, { name: '../wrong' }, { layer: 1 }]) assert.ok(await callFails(app, 'edit_sample', { sample, ...args }));
  assert.equal(store.samples.size, 1);
});

test('a disk file opens outside the project and only the processed copy enters history', async () => {
  const { app, sample, store, sampler } = setup();
  const source = { name: 'Disk.wav', buffer: store.samples.get(sample).buffer };
  const before = store.snapshot(), history = store.undoStack.length;
  const copy = await openSampleCopy(app, null, undefined, source);
  const preview = await copy.render({ start: 2000, end: 5000, channels: 'mono' });
  assert.equal(store.samples.size, 1);
  assert.equal(store.undoStack.length, history);
  assert.equal(store.snapshot(), before);
  await assert.rejects(copy.publish(preview, { kind: 'sampler', channel: sampler.id }), /new sampler/);
  const result = await copy.publish(preview);
  const saved = store.samples.get(result.sample);
  assert.equal(saved.name, 'Disk edit.wav');
  assert.equal(saved.buffer.length, 3000);
  assert.equal(saved.buffer.numberOfChannels, 1);
  assert.equal(store.samples.size, 2);
  assert.equal(store.undoStack.length, history + 1);
  store.undo();
  assert.equal(store.samples.size, 1);
  assert.equal(store.snapshot(), before);
});
