import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

function fixture() {
  const app = makeApp();
  const { store } = app;
  const editor = (id) => ({
    selection: new Set(),
    select(items) { this.selection = new Set(items); },
    revealSelection() { app.wm.active = { id }; },
  });
  app.wm = {};
  app.editors = Object.fromEntries(['piano', 'rack', 'mixer', 'playlist'].map((id) => [id, editor(id)]));
  app.editors.mixer.select = function (tracks, active) { this.selection = new Set(tracks); store.project.selected.mixer = active; };
  app.editors.mixer.select([0], 0);
  app.rackSelection = {
    list: () => [store.project.selected.channel],
    select(rows, active) { this.list = () => [...rows]; store.selectChannel(active); },
  };
  store.on('selection', () => app.editors.piano.selection.clear());
  const { id: channel } = store.selectedChannel;
  const pat = store.currentPattern;
  const list = pat.notes[channel] = [
    { p: 60, s: 8, l: 1, v: 0.8 }, { p: 60, s: 1, l: 1, v: 0.2 },
    { p: 60, s: 1, l: 1, v: 0.4 }, { p: 54, s: 0, l: 1, v: 0.3 },
  ];
  const clips = [0, 1, 2].map((track) => store.addClip({ pat: pat.id, start: 16 * track, track, len: 8 }));
  return { app, channel, list, clips };
}

test('a bad pattern or group member leaves every editor alone, including the previous highlights', async () => {
  const { app, channel, clips } = fixture();
  const before = await call(app, 'set_selection', { noteIndices: [2], clipIds: [clips[0].id], mixerTracks: [3, 4], focus: 'piano' });
  const history = app.store.undoStack.length;
  for (const bad of [
    { pattern: 'missing' }, { rackChannels: [channel] }, { rackChannels: ['Hat', 'Hat'] },
    { mixerTracks: [0, 1] }, { mixerTracks: [2], mixerTrack: 1 }, { mixerTracks: [2, 2] },
    { noteIndices: [0] }, { clipIds: [clips[1].id, 999999] }, { clipIds: [clips[0].id, clips[0].id] },
    { expectedRevision: 'stale' }, { expectedSelection: 'stale' },
  ]) {
    await callFails(app, 'set_selection', { channel: 'Hat', focus: 'mixer', ...bad });
    assert.deepEqual(await call(app, 'get_selection'), before);
  }
  assert.equal(app.store.undoStack.length, history);
  const selected = await call(app, 'set_selection', { rackChannels: ['Clap', 'Hat'], channel: 'Hat', mixerTracks: [500, 7], focus: 'rack' });
  assert.equal(selected.activeWindow, 'rack');
  assert.equal(selected.channel, app.store.selectedChannel.id);
  assert.equal(app.store.selectedChannel.name, 'Hat');
  assert.equal(selected.mixerTrack, 500);
  assert.deepEqual(selected.mixerTracks, [7, 500]);
  assert.equal(selected.noteCount, 0);
  assert.equal(selected.clipCount, 1);
  assert.equal(app.store.undoStack.length, history);
});

test('source note indices survive filtering, unisons and pagination and reject stale edits', async () => {
  const { app, channel, list } = fixture();
  const r = await call(app, 'get_pattern', { channel, from: 1, offset: 1, limit: 2, includeIndices: true });
  const notes = r.channels[0].notes;
  assert.deepEqual(notes.map((n) => [n.index, n.velocity]), [[2, 0.4], [0, 0.8]]);
  assert.equal((await call(app, 'get_pattern', { channel })).channels[0].notes[0].index, undefined);
  const args = { channel, expectedRevision: r.revision, filter: { indices: [2, 0], at: 1 }, expectedCount: 1 };
  await call(app, 'transform_notes', { ...args, op: 'properties', set: { pan: 0.8 } });
  assert.deepEqual(list.map((n) => n.pan), [undefined, undefined, 0.8, undefined]);
  assert.match(await callFails(app, 'remove_notes', args), /revision/i);
  for (const indices of [[1, 1], [1, 99], [-1], []]) await callFails(app, 'remove_notes', { channel, filter: { indices } });
  assert.equal(app.store.undoStack.length, 1);
  await call(app, 'set_notes', { channel, notes });
  assert.deepEqual(app.store.currentPattern.notes[channel].map((n) => n.v), [0.4, 0.8]);
  assert.equal('index' in app.store.currentPattern.notes[channel][0], false);
});

test('selection pages join the roll and Playlist without splitting the scope of an edit', async () => {
  const { app, channel, list, clips } = fixture();
  const ids = [clips[2].id, clips[1].id];
  const selected = await call(app, 'set_selection', { noteIndices: [2, 0], clipIds: ids });
  const first = await call(app, 'get_selection', { limit: 1 });
  assert.equal(first.selectionRevision, selected.selectionRevision);
  assert.deepEqual(first.page, { offset: 0, returned: 1, total: 4, nextOffset: 1 });
  assert.deepEqual(first.notes.map((n) => n.index), [0]);
  assert.equal(first.clipCount, 2);
  assert.equal(first.noteCount, 2);
  const next = await call(app, 'get_selection', { limit: 2, offset: 1, expectedSelection: first.selectionRevision });
  assert.equal(next.notes[0].index, 2);
  assert.equal(next.clips[0].track, 1);
  assert.deepEqual(next.clipIds, [ids[1]]);
  const filter = { selection: first.selectionRevision };
  await callFails(app, 'remove_notes', { channel: 'Clap', filter });
  await callFails(app, 'remove_notes', { channel, filter: { ...filter, indices: [1] } });
  await call(app, 'transform_notes', { channel, filter, op: 'mute', expectedCount: 2 });
  assert.deepEqual(list.map((n) => !!n.m), [true, false, true, false]);
  assert.match(await callFails(app, 'edit_clips', { action: 'remove', ...filter }), /selection changed/i);
  const { selectionRevision: selection } = await call(app, 'get_selection');
  assert.match(await callFails(app, 'edit_clips', { action: 'remove', selection, track: 0 }), /either/i);
  await call(app, 'edit_clips', { action: 'mute', selection });
  assert.deepEqual(clips.map((c) => c.mute), [false, true, true]);
  assert.equal(app.store.undoStack.length, 2);
});

test('an editor-only change invalidates the selection without invalidating the project revision', async () => {
  const { app, channel, list } = fixture();
  const { revision, selectionRevision: selection } = await call(app, 'set_selection', { noteIndices: [1] });
  app.editors.piano.select([list[2]]);
  const after = await call(app, 'get_selection', { expectedRevision: revision });
  assert.notEqual(after.selectionRevision, selection);
  await callFails(app, 'get_selection', { expectedSelection: selection });
  await callFails(app, 'remove_notes', { channel, filter: { selection } });
  await call(app, 'remove_notes', { channel, filter: { selection: after.selectionRevision } });
  assert.deepEqual(app.store.currentPattern.notes[channel].map((n) => n.v), [0.8, 0.2, 0.3]);
  const clear = await call(app, 'set_selection', { clipIds: [], noteIndices: [] });
  await callFails(app, 'remove_notes', { channel, filter: { selection: clear.selectionRevision } });
  await callFails(app, 'edit_clips', { action: 'remove', selection: clear.selectionRevision });
  await callFails(app, 'update_clips', { clips: [{ id: 6, mute: true }], expectedRevision: revision });
  assert.equal(app.store.undoStack.length, 1);
});

test('batched edits can preview exact notes with a project guard and cannot read live highlights', async () => {
  const { app, channel, clips } = fixture();
  const { revision, selectionRevision: selection } = await call(app, 'set_selection', { noteIndices: [1], clipIds: [clips[1].id] });
  const batch = (edits) => ({ edits, expectedRevision: revision, dryRun: true });
  const remove = (filter) => ({ tool: 'remove_notes', arguments: { channel, filter } });
  const clip = { tool: 'edit_clips', arguments: { action: 'mute', selection } };
  for (const edit of [remove({ selection }), clip]) assert.match(await callFails(app, 'apply_edits', batch([edit])), /batch expectedRevision/);
  const edit = remove({ indices: [1] });
  const preview = await call(app, 'apply_edits', batch([edit]));
  assert.equal(preview.results[0].value.removed, 1);
  edit.arguments.expectedRevision = revision;
  assert.match(await callFails(app, 'apply_edits', batch([edit])), /entire apply_edits/);
  assert.equal(app.store.undoStack.length, 0);
});
