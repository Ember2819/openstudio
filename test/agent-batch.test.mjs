import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

const steps = () => [
  { tool: 'set_project', arguments: { name: 'Bridge', mode: 'song', bpm: 92, timeSig: [6, 8] } },
  { tool: 'add_channel', as: 'keys', arguments: { type: 'instrument', instrument: 'Acoustic Grand Piano', mixer: 9 } },
  { tool: 'add_pattern', as: 'phrase', arguments: { name: 'Chord', bars: 2 } },
  { tool: 'set_notes', arguments: { pattern: { $ref: 'phrase.id' }, channel: { $ref: 'keys.id' }, notes: [{ pitch: 60, start: 0, length: 2 }] } },
  { tool: 'add_clips', as: 'part', arguments: { clips: [{ type: 'pattern', pattern: { $ref: 'phrase.id' }, start: 0, track: 0 }] } },
  { tool: 'update_clips', arguments: { clips: [{ id: { $ref: 'part.added.0.id' }, start: 12 }] } },
  { tool: 'set_effect', arguments: { track: { $ref: 'keys.mixer' }, type: 'delay' } },
];

test('preview and apply resolve earlier results without consuming ids or sending intermediate changes', async () => {
  const app = makeApp();
  const s = app.store;
  const before = s.snapshot();
  const { revision } = await call(app, 'get_project');
  assert.equal(typeof revision, 'string');
  const seen = [];
  s.on('project', () => seen.push(s.snapshot()));
  const edits = steps();
  const preview = await call(app, 'apply_edits', { edits, dryRun: true, expectedRevision: revision });
  assert.equal(preview.applied, false);
  assert.equal(preview.revision, revision);
  assert.equal(preview.results[2].value.steps, 24);
  assert.equal(preview.results[4].value.added[0].start, 0);
  assert.equal(preview.results[5].value.updated[0].start, 12);
  assert.deepEqual(edits, steps());
  assert.equal(s.snapshot(), before);
  assert.deepEqual(seen, []);
  assert.equal(app.calls.length, 0);
  assert.equal(s.dirty, false);
  assert.equal(s.undoStack.length, 0);
  const done = await call(app, 'apply_edits', { edits, expectedRevision: revision });
  assert.equal(done.applied, true);
  assert.notEqual(done.revision, revision);
  assert.deepEqual(done.results, preview.results);
  const after = s.snapshot();
  assert.deepEqual(seen, [after]);
  assert.equal(s.project.mixer[9].fx[0].type, 'delay');
  assert.equal(s.project.playlist.clips[0].len, 24);
  assert.equal(s.currentPattern.notes[s.selectedChannel.id].length, 1);
  assert.equal(s.undoStack.length, 1);
  assert.ok(s.undo());
  assert.equal(s.snapshot(), before);
  assert.ok(s.redo());
  assert.equal(s.snapshot(), after);
});

test('a late error names the edit and leaves the project, title, playback and both history stacks untouched', async () => {
  const app = makeApp();
  app.store.addPattern('Can redo me');
  app.store.undo();
  const before = app.store.snapshot();
  const titleChanges = [];
  globalThis.window = { studioAPI: { setTitle: (s) => titleChanges.push(s) } };
  const edits = [...steps(), { tool: 'set_effect', arguments: { track: 15, slot: 8, on: true } }];
  const message = await callFails(app, 'apply_edits', { edits });
  assert.match(message, /edit 8.*set_effect/i);
  assert.deepEqual(titleChanges, []);
  assert.equal(app.calls.length, 0);
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.store.undoStack.length, 0);
  assert.equal(app.store.redoStack.length, 1);
  assert.equal(app.transport.mode, 'pattern');
});

test('stale revisions detect direct UI edits as well as a switch to a same-named project', async () => {
  const app = makeApp();
  const { revision } = await call(app, 'get_project');
  app.store.project.mixer[1].pan = 0.4;
  const stale = () => callFails(app, 'apply_edits', { expectedRevision: revision, edits: steps() });
  assert.match(await stale(), /revision/i);
  assert.equal(app.store.project.mixer[1].pan, 0.4);
  app.store.resetToDefault();
  assert.match(await stale(), /revision/i);
});

test('an edit made while a batch awaits an audio decode wins the conflict', async () => {
  const app = makeApp();
  const id = app.store.addSample('Sample', new ArrayBuffer(1));
  app.engine.ensureSample = async () => {
    app.store.project.name = 'Edited while decoding';
    return { duration: 2 };
  };
  const edits = [{ tool: 'add_clips', arguments: { clips: [{ type: 'audio', sample: id, track: 1, start: 0 }] } }];
  assert.match(await callFails(app, 'apply_edits', { edits }), /changed|revision/i);
  assert.equal(app.store.project.name, 'Edited while decoding');
  assert.equal(app.store.project.playlist.clips.length, 0);
  assert.equal(app.store.undoStack.length, 0);
});

test('a batch rejects non-edit actions, duplicate aliases and references outside an earlier result', async () => {
  const app = makeApp();
  const s = app.store;
  const initial = s.snapshot();
  const add = { tool: 'add_pattern', as: 'one' };
  for (const edit of [
    { tool: 'save_project', arguments: { path: '/never.osp' } },
    { tool: 'apply_edits', arguments: { edits: [add] } },
    { tool: 'add_channel', arguments: { type: 'sampler', path: '/never.wav' } },
    { tool: 'set_zones', arguments: { channel: 1, zones: [{ path: '/never.wav' }] } },
    { tool: 'edit_clips', arguments: { action: 'render_to_audio', ids: [2] } },
    { tool: 'markers', arguments: { action: 'jump', id: 0 } },
    { tool: 'set_project', arguments: { metronome: true } },
    add,
    ...['one.toString', 'one.invalid', 'later.id', 'one.__proto__'].map(($ref) => ({ tool: 'update_pattern', arguments: { pattern: { $ref }, name: 'No' } })),
  ]) {
    await callFails(app, 'apply_edits', { edits: [add, edit] });
    assert.equal(s.snapshot(), initial);
    assert.equal(s.undoStack.length, 0);
  }
  assert.equal(app.written.size, 0);
});

test('batch zones and timed slices use project samples only and commit together in the target meter', async () => {
  const app = makeApp();
  const { store } = app;
  const low = store.addSample('Keys_C5+V1-60.wav', new ArrayBuffer(4));
  const high = store.addSample('Keys_C5+V61-127.wav', new ArrayBuffer(4));
  const before = store.snapshot();
  const edits = [
    { tool: 'add_channel', as: 'sampled', arguments: { type: 'sampler', sample: low } },
    { tool: 'set_zones', arguments: { channel: { $ref: 'sampled.id' }, zones: [{ sample: low }, { sample: high }] } },
    { tool: 'set_project', arguments: { timeSig: [6, 8] } },
    { tool: 'add_channel', as: 'loop', arguments: { type: 'sampler', sample: high } },
    { tool: 'slice_sample', arguments: { channel: { $ref: 'loop.id' }, mode: 'equal', count: 6, toPattern: true, bars: 3 } },
  ];
  const draft = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(draft.results[1].value.zones[1].velocity[0], 61 / 127);
  assert.equal(draft.results[4].value.notesWritten, 6);
  assert.equal(store.snapshot(), before);
  const files = [...edits, { tool: 'set_zones', arguments: { channel: { $ref: 'loop.id' }, zones: [{ path: '/no.wav' }] } }];
  assert.match(await callFails(app, 'apply_edits', { edits: files }), /Import the sample first/);
  assert.equal(store.snapshot(), before);
  const result = await call(app, 'apply_edits', { edits, expectedRevision: draft.revision });
  const loop = result.results[3].value.id;
  assert.equal(store.channel(result.results[0].value.id).zones[1].sampleId, high);
  assert.deepEqual(store.currentPattern.notes[loop].map((n) => n.s), [0, 6, 12, 18, 24, 30]);
  assert.equal(store.currentPattern.bars, 3);
  assert.equal(store.undoStack.length, 1);
  assert.ok(store.undo());
  assert.equal(store.snapshot(), before);
});
