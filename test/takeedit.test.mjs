import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { editTakes, stackable } from '../src/takeedit.js';
import { takeStack } from '../src/takegroups.js';
import { copyClips, sliceClip } from '../src/clipedit.js';
import { pruneGroups } from '../src/playlistops.js';
import { editTime } from '../src/timeedit.js';

function setup() {
  const app = makeApp(), { store, actions } = app;
  store.project.bpm = 120;
  const data = new Float32Array(8000);
  const buffer = { length: data.length, duration: 1, numberOfChannels: 1, sampleRate: 8000, getChannelData: () => data };
  const takes = actions.addAudioTakes([
    { step: 0, mute: false, group: 1, buffer },
    { step: 8, mute: true, group: 2, buffer },
    { step: 8, mute: false, group: 2, buffer },
    { step: 24, mute: false, group: 3, buffer },
  ]);
  const [, a, b] = takes;
  const heard = (step) => store.project.playlist.clips.filter((c) => !c.mute && c.start <= step && c.start + c.len > step)
    .map((c) => c.sampleId);
  return { app, store, takes, a, b, heard };
}

test('loop passes are linked independently of pickup, seek and move groups, including reload', () => {
  const { store, takes, a, b } = setup();
  assert.equal(takes[0].takeGroup, undefined);
  assert.equal(takes[3].takeGroup, undefined);
  assert.equal(a.takeGroup, b.takeGroup);
  assert.equal(a.takePass, 1);
  assert.equal(b.takePass, 2);
  a.group = b.group = 'g4400';
  const file = JSON.parse(store.serialize());
  file.playlist.clips[1].takeGroup = file.playlist.clips[2].takeGroup = 't5000';
  Object.assign(file.playlist.clips[0], { takeGroup: 't5000', takePass: -1 });
  file.nextId = 1;
  store.load(JSON.stringify(file));
  const clips = store.project.playlist.clips;
  assert.equal(clips[0].takeGroup, undefined);
  assert.equal(clips[1].group, 'g4400');
  assert.deepEqual(takeStack(store, clips[2]).map(({ number, live }) => [number, live]), [[1, 0], [2, 1]]);
  assert.ok(store.uid() > 5000);
});

test('a comp keeps all sources and preserves the other pass outside the selected phrase', () => {
  const { store, a, b, heard } = setup();
  const before = store.snapshot();
  const out = editTakes(store, 'choose', [a], { start: 9.125, end: 11.5 });
  assert.equal(out.added.length, 4);
  assert.equal(store.samples.size, 4);
  for (const step of [8, 9.124, 9.125, 11.499, 11.5, 15.999]) {
    assert.deepEqual(heard(step), [step >= 9.125 && step < 11.5 ? a.sampleId : b.sampleId]);
  }
  assert.deepEqual(out.changed.map((c) => [c.start, c.len, c.offset]), [[9.125, 2.375, 1.125], [9.125, 2.375, 1.125]]);
  const after = store.snapshot();
  assert.equal(editTakes(store, 'choose', [a], { start: 9.125, end: 11.5 }).changed.length, 0);
  assert.equal(store.snapshot(), after);
  store.undo();
  assert.equal(store.snapshot(), before);
  store.redo();
  assert.equal(store.snapshot(), after);
});

test('a punch between samples can use the exact ruler range without accepting longer gaps', () => {
  const { store, actions } = makeApp();
  store.project.bpm = 133.3;
  const sampleRate = 44100, length = Math.floor(4.5 * 15 / store.project.bpm * sampleRate);
  const data = new Float32Array(length);
  const buffer = { length, sampleRate, duration: length / sampleRate, numberOfChannels: 1, getChannelData: () => data };
  const [pass] = actions.addAudioTakes([true, false].map((mute) => ({ mute, buffer, group: 1, step: 6.25 })));
  assert.ok(pass.len < 4.5);
  assert.throws(() => editTakes(store, 'choose', [pass], { start: 6.25, end: 10.751 }), /cover/);
  editTakes(store, 'choose', [pass], { start: 6.25, end: 10.75 });
  assert.equal(pass.mute, false);
});

test('a later choice can span several previous cuts, and a whole pass activates all its pieces', () => {
  const { store, a, b, heard } = setup();
  editTakes(store, 'choose', [a], { start: 9, end: 11 });
  editTakes(store, 'choose', [b], { start: 10, end: 12 });
  assert.deepEqual(heard(9.5), [a.sampleId]);
  assert.deepEqual(heard(10), [b.sampleId]);
  editTakes(store, 'choose', [a]);
  assert.ok(store.project.playlist.clips.filter((c) => c.takeGroup).every((c) => c.mute === (c.takePass === 2)));
  const active = heard(12.5);
  editTakes(store, 'unstack', [a]);
  assert.deepEqual(heard(12.5), active);
  assert.equal(store.project.playlist.clips.some((c) => c.takeGroup), false);
});

test('partial passes, missing segments and inactive references cannot silence a whole phrase', () => {
  const { store, a, b } = setup();
  const tail = sliceClip(store, a, 10);
  tail.start += 1;
  const before = store.snapshot();
  const choose = (clips, start, end) => editTakes(store, 'choose', clips, { start, end });
  assert.throws(() => choose([a], 9, 12), /cover/);
  assert.throws(() => choose([a], 10, 10), /nonempty/);
  assert.throws(() => choose([a], 16, 17.25), /cover/);
  assert.throws(() => choose([a, b], 8, 9), /one clip/);
  assert.throws(() => choose([{ ...a }], 8, 9), /current Playlist/);
  assert.throws(() => editTakes(store, 'stack', [b, b]), /distinct/);
  assert.equal(store.snapshot(), before);
});

test('copying take stacks and duplicating time makes independent choices, even after a partial copy', () => {
  const { store, a, b, heard } = setup();
  const [one] = copyClips(store, [a], 32);
  assert.equal(one.takeGroup, undefined);
  const clips = copyClips(store, [a, b], 8);
  assert.notEqual(a.takeGroup, clips[0].takeGroup);
  assert.equal(clips[0].takeGroup, clips[1].takeGroup);
  editTakes(store, 'choose', [clips[0]]);
  assert.deepEqual(heard(9), [b.sampleId]);
  assert.deepEqual(heard(17), [a.sampleId]);
  editTime(store, 'duplicate', 8, 16);
  const list = store.project.playlist.clips;
  assert.equal(new Set(list.filter((c) => c.takeGroup).map((c) => c.takeGroup)).size, 3);
  const stack = list.filter((c) => c.start === 16);
  assert.equal(stack.length, 2);
  sliceClip(store, stack[0], 17);
  list.splice(list.indexOf(stack[1]), 1);
  pruneGroups(store);
  assert.equal(stack[0].takeGroup, undefined);
});

test('MCP can preview a stack and choose by clip id, refusing stale changes and incomplete ranges', async () => {
  const { app, store, a, b, heard } = setup();
  editTakes(store, 'unstack', [b]);
  assert.ok(stackable([a, b]));
  assert.ok(!stackable([a, store.project.playlist.clips[0]]));
  const before = store.snapshot();
  const edits = [
    { tool: 'edit_takes', arguments: { action: 'stack', ids: [b.id, a.id] } },
    { tool: 'edit_takes', arguments: { action: 'choose', ids: [a.id], range: { start: 8, end: 10 } } },
  ];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(store.snapshot(), before);
  const edited = await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.deepEqual(edited.results, preview.results);
  assert.deepEqual(heard(9), [a.sampleId]);
  assert.deepEqual(heard(10), [b.sampleId]);
  const args = { action: 'choose', ids: [a.id] };
  const playlist = await call(app, 'get_playlist', { track: 0 });
  assert.ok(playlist.clips.some((c) => c.take?.pass === 2));
  assert.match(await callFails(app, 'edit_takes', { ...args, expectedRevision: preview.revision }), /revision/);
  assert.match(await callFails(app, 'edit_takes', { ...args, range: { start: 5, end: 10 } }), /cover/);
  store.undo();
  assert.equal(store.snapshot(), before);
});
