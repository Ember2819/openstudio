import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call } from './agent-fixture.mjs';
import { Store } from '../src/state.js';
import { overlapLayout, playbackClips } from '../src/audio/crossfades.js';
import { playlistSources } from '../src/audio/playlist-live.js';
import { sliceClip } from '../src/clipedit.js';

function setup() {
  const app = makeApp();
  const { store } = app;
  store.project.bpm = 120;
  store.project.playlist.autoCrossfades = true;
  const sampleId = store.addSample('Test', new ArrayBuffer(8), { duration: 4 });
  const add = (start, len = 8, track = 0) => store.addClip({ type: 'audio', track, sampleId, start, len });
  return { app, store, add };
}

test('overlaps work in any stacking order, including a front clip covering two others', () => {
  const { store, add } = setup();
  const a = add(0), c = add(12), b = add(6);
  const before = store.snapshot();
  const { effective, behind, automatic } = overlapLayout(store);
  assert.equal(effective.get(a).fadeOut, 2);
  assert.equal(effective.get(b).fadeIn, 2);
  assert.equal(effective.get(b).fadeOut, 2);
  assert.equal(effective.get(c).fadeIn, 2);
  assert.deepEqual(behind.get(b), [{ back: a, start: 6, end: 8 }, { back: c, start: 12, end: 14 }]);
  assert.equal(automatic.get(b).fadeIn.left, a);
  assert.equal(playlistSources(store).audio.get(c.id).clip.fadeInCurve, 'smooth');
  assert.equal(store.snapshot(), before);
  c.start = 14;
  const next = playbackClips(store);
  assert.equal(next.get(b).fadeOut, undefined);
  assert.equal(next.get(b).fadeIn, 2);
  assert.equal(next.has(c), false);
});

test('manual edges, muted or contained takes, unrelated lanes and three-way overlaps', () => {
  const { store, add } = setup();
  const a = add(0), b = add(6), c = add(12);
  const pairs = () => [...overlapLayout(store).automatic.values()].map((v) => v.fadeOut?.left.id).filter(Boolean);
  a.fadeIn = 1;
  add(5, 3, 1);
  assert.deepEqual(pairs(), [a.id, b.id]);
  b.fadeIn = 0.25;
  assert.deepEqual(pairs(), [b.id]);
  c.manualFades = true;
  assert.deepEqual(pairs(), []);
  delete b.fadeIn;
  delete c.manualFades;
  const d = add(7, 1);
  assert.deepEqual(pairs(), [b.id]);
  d.mute = true;
  assert.deepEqual(pairs(), [a.id, b.id]);
  const bed = add(0, 21);
  assert.deepEqual(pairs(), []);
  bed.mute = true;
  b.mute = true;
  assert.deepEqual(pairs(), []);
});

test('empty space at the end of a long clip cannot generate an automatic fade', () => {
  const { store, add } = setup();
  const a = add(0, 44), b = add(31, 16);
  assert.equal(overlapLayout(store).effective.get(a).fadeOut, 1);
  a.offset = 2;
  assert.equal(overlapLayout(store).effective.size, 0);
  a.stretch = { mode: 'stretch', bpm: 140 };
  assert.equal(overlapLayout(store).effective.get(b).fadeIn, 4 * 140 / 15 - 2 - 31);
  a.reverse = true;
  assert.equal(overlapLayout(store).effective.get(a).fadeOut, 4 * 140 / 15 - 2 - 31);
});

test('cutting either side of a blend keeps the transition as editable fades, through reload', () => {
  const { store, add } = setup();
  const a = add(0), b = add(5), c = add(11);
  c.manualFades = true;
  const right = sliceClip(store, a, 6.75);
  assert.equal(b.fadeIn, 3);
  assert.equal(right.fadeOut, 1.25);
  assert.equal(a.fadeOut, 1.75);
  const joined = playbackClips(store);
  assert.equal(joined.get(a).fadeOut, 3);
  assert.equal(joined.get(a).fadeOutRange, undefined);
  assert.equal(joined.get(right), null);
  const other = new Store();
  other.load(store.serialize());
  assert.equal(other.project.playlist.autoCrossfades, true);
  assert.equal(other.project.playlist.clips[2].manualFades, true);
  assert.equal(playbackClips(other).get(other.project.playlist.clips[0]).fadeOut, 3);
});

test('splitting both copies at any fractional point leaves one continuous source per take', () => {
  const { store, add } = setup();
  for (let i = 1; i < 32; i++) for (let j = 1; j < 32; j++) {
    const list = store.project.playlist.clips;
    list.length = 0;
    const a = add(0), b = add(4);
    sliceClip(store, a, i / 4);
    sliceClip(store, b, 4 + j / 4);
    const joins = playbackClips(store);
    const result = list.map((c) => joins.has(c) ? joins.get(c) : c).filter(Boolean);
    assert.deepEqual(result.map((c) => [c.start, c.len, c.fadeIn, c.fadeOut]), [
      [0, 8, undefined, 4], [4, 8, 4, undefined],
    ]);
  }
});

test('MCP exposes derived edges separately and can opt out, reset, preview and undo', async () => {
  const { app, store, add } = setup();
  const a = add(0), b = add(5);
  delete store.project.playlist.autoCrossfades;
  const args = { edits: [{ tool: 'set_project', arguments: { autoCrossfades: true } }] };
  await call(app, 'apply_edits', { ...args, dryRun: true });
  assert.ok(!store.project.playlist.autoCrossfades);
  await call(app, 'apply_edits', args);
  const read = () => call(app, 'get_playlist', { track: 0 });
  const state = await read();
  assert.deepEqual(state.clips.map((c) => c.automaticFades), [['fadeOut'], ['fadeIn']]);
  assert.equal(state.clips[0].fadeOut, 3);
  assert.equal(state.autoCrossfades, true);
  await call(app, 'update_clips', { clips: [{ id: b.id, manualFades: true }] });
  assert.equal((await read()).clips[0].fadeOut, undefined);
  await call(app, 'update_clips', { clips: [{ id: b.id, manualFades: false }] });
  assert.equal((await read()).clips[0].fadeOut, 3);
  await call(app, 'edit_clips', { action: 'slice', ids: [a.id, b.id], at: 6 });
  const cut = await read();
  assert.ok(cut.clips.every((v) => !v.automaticFades));
  assert.equal(cut.clips.length, 4);
  store.undo();
  assert.deepEqual((await read()).clips, state.clips);
});
