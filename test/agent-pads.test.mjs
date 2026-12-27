import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('agents inspect a kit one pad or bank at a time and round-trip the returned settings', async () => {
  const app = makeApp();
  const kit = await call(app, 'add_channel', { type: 'pads' });
  assert.equal(kit.name, 'Drum pads');
  assert.equal(kit.role, 'drums');
  assert.equal(kit.pads.length, 16);
  assert.equal(kit.pads[0].name, 'Kick');
  assert.equal((await call(app, 'get_pads')).pads.length, 32);
  assert.equal((await call(app, 'get_pads', { bank: 'B' })).pads[15].pad, 'B16');
  const { pads, revision } = await call(app, 'get_pads', { pad: 1 });
  const length = app.store.undoStack.length;
  assert.equal((await call(app, 'set_pads', { expectedRevision: revision, pads })).changed, 0);
  assert.equal(app.store.undoStack.length, length);
  const result = await call(app, 'set_pads', { expectedRevision: revision, pads: [{ ...pads[0], key: 'C5', name: 'Bass drum', mixer: 10 }] });
  assert.equal(result.changed, 2);
  assert.equal(result.pads[1].key, 36);
  assert.deepEqual((await call(app, 'get_mixer_track', { track: 10 })).pads, [{ pad: 'A1', channel: kit.id }]);
  const { played } = await call(app, 'preview_note', { channel: kit.id });
  assert.deepEqual(played, [60]);
  assert.match(await callFails(app, 'set_pads', { expectedRevision: revision, pads }), /revision/);
  await call(app, 'history', { action: 'undo' });
  assert.deepEqual((await call(app, 'get_pads', { pad: 'a1' })).pads, pads);
});

test('a batch can preview and commit a sample map, mixer routes and notes in one undo step', async () => {
  const app = makeApp();
  const id = app.store.addSample('Soft.wav', new ArrayBuffer(4));
  const before = app.store.snapshot();
  const channel = { $ref: 'kit.id' };
  const edits = [
    { as: 'kit', tool: 'add_channel', arguments: { type: 'pads', emptyPads: true } },
    { as: 'map', tool: 'set_pads', arguments: { channel, pads: [
      { pad: 'B12', key: 'D3', mixer: 12, cutBy: 1, spread: true, gate: true, layers: [
        { sample: id, start: 0.5, reverse: true }, { voice: 'snarefat', pan: -0.5, gain: 0.7 },
      ] },
      { pad: 'A7', layers: [{ voice: 'hat' }], cut: 1 },
    ] } },
    { tool: 'set_steps', arguments: { channel, grid: 'X..x', pitch: 'D3' } },
  ];
  const draft = await call(app, 'apply_edits', { dryRun: true, edits });
  assert.equal(app.store.snapshot(), before);
  const result = await call(app, 'apply_edits', { expectedRevision: draft.revision, edits });
  assert.deepEqual(result.results, draft.results);
  const part = app.store.selectedChannel;
  const { pads } = await call(app, 'get_pads', { pad: 'B12' });
  assert.equal(pads[0].key, 38);
  assert.equal(pads[0].gate, true);
  assert.deepEqual(pads[0].layers.map((v) => [v.sample, v.min, v.max]), [[id, 1, 64], [undefined, 65, 127]]);
  assert.equal(pads[0].layers[0].start, 0.5);
  const notes = app.store.currentPattern.notes[part.id];
  assert.deepEqual(notes.map((n) => n.p), [38, 38]);
  assert.equal(app.store.undoStack.length, 1);
  await call(app, 'history', { action: 'undo' });
  assert.equal(app.store.snapshot(), before);
  assert.ok(app.store.samples.has(id));
});

test('one invalid pad, source or velocity range rolls back the entire kit edit', async () => {
  const app = makeApp();
  await call(app, 'add_channel', { type: 'pads' });
  const before = app.store.snapshot();
  const undo = app.store.undoStack.length;
  for (const bad of [
    { pad: 2, layers: [{ sample: 999 }] }, { pad: 2, layers: [{}] }, { pad: 2, layers: [{ voice: 'kick', reverse: true }] },
    { pad: 2, layers: [{ voice: 'ride', min: 92, max: 10 }] }, { pad: 2, layers: [{ voice: 'ride', sample: 11 }] },
    { pad: 2, key: 122 }, { pad: 'a1' }, { pad: 33 }, { pad: 'B17' }, { pad: 'C1' }, { pad: 2, mixer: 126 },
  ]) {
    await callFails(app, 'set_pads', { pads: [{ pad: 'A1', key: 122, name: 'Changed' }, bad] });
    assert.equal(app.store.snapshot(), before);
    assert.equal(app.store.undoStack.length, undo);
  }
  await call(app, 'set_pads', { pads: [{ pad: 'A1', layers: [], mixer: null }] });
  const result = await call(app, 'get_pads', { pad: 'A1' });
  assert.deepEqual(result.pads[0].layers, []);
  assert.equal(result.pads[0].key, 36);
});
