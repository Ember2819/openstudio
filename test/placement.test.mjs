import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, PLAYLIST_TRACKS } from '../src/state.js';
import { addMarker, nextMarker, splitByChannel, groupClips } from '../src/playlistops.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

function add(store, track, start = 0, len = 16) {
  return store.addClip({ pat: store.currentPattern.id, track, start, len });
}

function fill(store) {
  for (let i = 0; i < PLAYLIST_TRACKS; i++) add(store, i);
}

function makeSplit(store) {
  for (const c of store.project.channels.slice(0, 2)) store.addNote(store.currentPattern, c.id, { p: 60, s: 16, l: 1 });
  store.currentPattern.bars = 1; // older files can be shorter than their notes
}

test('free tracks respect the exact range, track mutes and an audio clip’s destination', () => {
  const store = new Store();
  add(store, 0, 0, 2.25);
  store.project.playlist.tracks[1].mute = true;
  store.project.playlist.tracks[2].mixer = 3;
  assert.equal(store.freePlaylistTracks(2, 1)[0], 2);
  assert.equal(store.freePlaylistTracks(2, 1, { audio: true })[0], 3);
  assert.equal(store.freePlaylistTracks(2.25, 1)[0], 0);
  for (const i of [-1, 0.1, PLAYLIST_TRACKS, NaN]) assert.throws(() => add(store, i), /track/i);
});

test('a full timeline refuses automatic MCP placements in one undo-safe edit', async () => {
  const app = makeApp();
  const s = app.store;
  fill(s);
  const before = s.snapshot();
  assert.match(await callFails(app, 'create_automation', { target: { kind: 'tempo' } }), /free playlist track/i);
  assert.match(await callFails(app, 'arrange', { start: 1, sections: [{ bars: 1, clips: [{ pattern: s.currentPattern.id }] }] }), /free playlist track/i);
  assert.equal(s.snapshot(), before);
  assert.equal(s.dirty, false);
  assert.equal(s.undoStack.length, 0);
  // The user may still explicitly ask for an overlap.
  const placed = await call(app, 'create_automation', { target: { kind: 'tempo' }, track: 0 });
  assert.equal(placed.clips[0].track, 0);
});

test('a take is preserved on a valid lane even with all tracks in use', () => {
  const app = makeApp();
  const s = app.store;
  fill(s);
  const buf = { length: 128, sampleRate: 48000, duration: 128 / 48000, numberOfChannels: 1, getChannelData: () => new Float32Array(128) };
  const clip = app.actions.addAudioTake(buf, 1);
  assert.ok(s.project.playlist.tracks[clip.track]);
  assert.equal(s.samples.get(clip.sampleId).buffer, buf);
  assert.ok(s.undo());
  assert.equal(s.samples.size, 0);
  assert.equal(s.project.playlist.clips.length, PLAYLIST_TRACKS);
});

test('split preserves playback length, clip grouping and distinct lanes at the bottom edge', () => {
  const s = new Store();
  makeSplit(s);
  const original = add(s, PLAYLIST_TRACKS - 1, 0, 48);
  original.offset = 1.5;
  const group = groupClips(s, [original, add(s, 120, 64)]);
  add(s, 0, 0, 1);
  const parts = splitByChannel(s, original);
  assert.deepEqual(parts.map((p) => p.track), [PLAYLIST_TRACKS - 1, 1]);
  for (const part of parts) {
    assert.equal(part.group, group);
    assert.equal(part.offset, 1.5);
    assert.equal(s.patternSteps(s.pattern(part.pat)), 32);
  }
  const before = s.snapshot();
  assert.deepEqual(splitByChannel(s, original), []);
  assert.equal(s.snapshot(), before);
});

test('split checks there is room before changing any clip or pattern', () => {
  const s = new Store();
  makeSplit(s);
  fill(s);
  const before = s.snapshot();
  assert.throws(() => splitByChannel(s, s.project.playlist.clips[1]), /free playlist track/i);
  assert.equal(s.snapshot(), before);
});

test('arrange and automation use the project’s 6/8 bars, including auto-append', async () => {
  const app = makeApp();
  const s = app.store;
  s.project.timeSig = [6, 8];
  const a = await call(app, 'create_automation', { target: { kind: 'tempo' } });
  assert.equal(a.length, 12);
  const r = await call(app, 'arrange', { sections: [{ bars: 3, clips: [{ pattern: s.currentPattern.id, at: 1 }] }] });
  assert.equal(r.clips[0].startBar, 3);
  const clip = s.project.playlist.clips.at(-1);
  assert.equal(clip.start, 24);
  assert.equal(clip.len, 24);
});

test('backwards marker navigation reaches markers less than half a step apart', () => {
  const s = new Store();
  const a = addMarker(s, 3.25);
  const b = addMarker(s, 3.5);
  assert.equal(nextMarker(s, b.step, -1), a);
  assert.equal(nextMarker(s, a.step), b);
});

test('an async MIDI import cannot spill into a newly opened project', async () => {
  const app = makeApp();
  app.store.toggleStep(app.store.currentPattern, app.store.selectedChannel.id, 0, true);
  await call(app, 'export_midi', { path: '/test.mid' });
  const file = { name: 'test.mid', arrayBuffer: async () => app.written.get('/test.mid') };
  const imported = app.actions.importMidiFile(file);
  app.store.resetToDefault();
  assert.equal(await imported, null);
  assert.equal(app.store.dirty, false);
  app.files.read = async () => { app.store.resetToDefault(); return file.arrayBuffer(); };
  assert.match(await callFails(app, 'import_midi', { path: '/test.mid' }), /project changed/i);
  assert.equal(app.store.dirty, false);
});

test('split carries solo to an empty lane without enabling unrelated clips after the split', () => {
  const s = new Store();
  makeSplit(s);
  const original = add(s, 0);
  s.project.playlist.tracks[0].solo = true;
  add(s, 1, 64);
  const parts = splitByChannel(s, original);
  assert.deepEqual(parts.map((c) => c.track), [0, 2]);
  assert.deepEqual(s.project.playlist.tracks.slice(0, 3).map((t) => t.solo), [true, false, true]);
});

test('MCP render reports only clips that reached the render', async () => {
  const app = makeApp();
  const s = app.store;
  const a = add(s, 0), b = add(s, 1);
  s.project.playlist.tracks[0].solo = true;
  const auto = s.addClip({ type: 'auto', track: 2, start: 0, len: 4 });
  app.actions.renderClipsToAudio = async (ids) => {
    assert.deepEqual(ids, [a.id]);
    return s.addClip({ type: 'audio', track: 3, start: 0, len: 16 });
  };
  const rendered = await call(app, 'edit_clips', { action: 'render_to_audio', ids: [a.id, b.id, auto.id] });
  assert.deepEqual(rendered.muted, [a.id]);
  assert.match(await callFails(app, 'edit_clips', { action: 'render_to_audio', ids: [b.id, auto.id] }), /audible/);
});
