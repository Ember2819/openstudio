import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { buildFlp } from './flp-fixture.mjs';
import { parseFlp, importFlp, flpSamplePaths } from '../src/flp.js';
import { channelGain } from '../src/util.js';
import { clipMixer } from '../src/timeline.js';
import { openClipDraft } from '../src/clipdraft.js';
import { audioJoins } from '../src/audio/clipfades.js';
import { playlistSources } from '../src/audio/playlist-live.js';
import { renderPlan } from '../src/audio/render-plan.js';
import { fedTracks } from '../src/ui/mixerlogic.js';
import { mixerSources } from '../src/mixersources.js';
import { moveInserts } from '../src/mixerorder.js';
import { stemSources, stemCopy } from '../src/agent/stems.js';

function song() {
  const app = makeApp(), s = app.store, p = s.project;
  p.mode = 'song';
  p.playlist.tracks[0].mixer = 9;
  const sampleId = s.addSample('Take.wav', new ArrayBuffer(8), { duration: 20 });
  const part = { type: 'audio', track: 0, start: 0, len: 4, sampleId };
  const a = s.addClip(part);
  const b = s.addClip({ ...part, start: 4, offset: 4, mixer: 500, pan: 0.25 });
  const c = s.addClip({ ...part, start: 8, offset: 8, mixer: 0 });
  return { app, s, p, a, b, c };
}

test('a mixed FLP lane keeps every destination, including master, with the channel level and pan', () => {
  const flp = parseFlp(buildFlp());
  const source = flp.channels.find((ch) => ch.kind === 'audio');
  source.pan = 3200;
  source.vol = 6400;
  source.insert = 14;
  const second = { ...source, pan: 6400, vol: 0, insert: 0, index: 63 };
  flp.channels.push(second);
  const item = flp.arrangements[0].items.find((it) => it.channel === source.index);
  flp.arrangements[0].items = [item, { ...item, pos: 192, channel: second.index }, { ...item, track: 8 }];
  const s = new Store();
  const samples = new Map(flpSamplePaths(flp).map((ref) => [ref, { name: ref, data: new ArrayBuffer(4) }]));
  importFlp(s, flp, { samples });
  const [left, silent, ordinary] = s.project.playlist.clips;
  assert.equal(left.mixer, 14);
  assert.equal(left.pan, -0.5);
  assert.equal(left.gain, channelGain(0.5));
  assert.equal(silent.mixer, 0);
  assert.equal(silent.gain, 0);
  assert.equal(ordinary.mixer, undefined);
  assert.equal(s.project.playlist.tracks[8].mixer, 14);
});

test('slices only share playback buffers with matching pan and output', () => {
  const { a, b } = song();
  assert.equal(audioJoins([a, b]).size, 0);
  delete b.pan;
  assert.equal(audioJoins([a, b]).size, 0);
  delete b.mixer;
  b.pan = 0.25;
  assert.equal(audioJoins([a, b]).size, 0);
  a.pan = 0.25;
  assert.equal(audioJoins([a, b]).get(a).len, 8);
});

test('the live scheduler, offline planner, stem list, meters and strip reservation agree', () => {
  const { app, p, s, a, b, c } = song();
  const current = playlistSources(s);
  assert.deepEqual([...current.audio.values()].map((r) => r.mixer), [9, 500, 0]);
  const after = () => playlistSources(s).audio;
  b.pan = -0.75;
  assert.notEqual(after().get(b.id).key, current.audio.get(b.id).key);
  b.pan = 0.25;
  p.playlist.tracks[0].mixer = 31;
  assert.notEqual(after().get(a.id).key, current.audio.get(a.id).key);
  for (const clip of [b, c]) assert.equal(after().get(clip.id).key, current.audio.get(clip.id).key);
  assert.deepEqual(renderPlan(s, 0, 16).tracks, new Set([0, 31, 500]));
  assert.deepEqual(renderPlan(s, 0, 16, new Set([c.id])).tracks, new Set([0]));
  for (const tracks of [s.usedMixerTracks(), fedTracks(p), new Set(app.actions.stemTracks())]) {
    assert.ok(tracks.has(31) && tracks.has(500) && !tracks.has(9));
  }
  const inputs = mixerSources(p);
  for (const i of [31, 0, 500]) assert.deepEqual(inputs[i].lanes, [0]);
  const before = s.snapshot(), key = after().get(b.id).key;
  moveInserts(s, [500], -400);
  assert.equal(b.mixer, 100);
  assert.equal(after().get(b.id).key, key);
  assert.equal(p.playlist.tracks[0].mixer, 31);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('Auto Mix measures each lane output in isolation with the audible crossfade', () => {
  const { s, p, a, b } = song();
  a.len = 6;
  p.playlist.autoCrossfades = true;
  const sources = stemSources(s, { from: 0, to: 8 });
  assert.deepEqual(sources.map((c) => c.mixer), [9, 500]);
  for (const source of sources) {
    const copy = stemCopy(s, source);
    const kept = copy.project.playlist.clips.filter((c) => !c.mute);
    assert.equal(kept.length, 1);
    assert.equal(clipMixer(copy.project, kept[0]), source.mixer);
    assert.equal(kept[0][source.mixer === 9 ? 'fadeOut' : 'fadeIn'], 2);
  }
  assert.ok(!a.fadeOut && !b.fadeIn && p.playlist.autoCrossfades);
});

test('a local draft can pin master, follow a new lane or switch to another output before applying', async () => {
  const { app, b, p, s } = song();
  const draft = await openClipDraft(app, b);
  p.playlist.tracks[1].mixer = 6;
  draft.change('mixer', 0);
  draft.change('track', 1);
  assert.equal(clipMixer(p, draft.clip), 0);
  draft.change('mixer', null);
  assert.equal(clipMixer(p, draft.clip), 6);
  assert.throws(() => draft.change('mixer', 501), /mixer/);
  assert.throws(() => draft.change('pan', -101), /Pan/);
  draft.change('pan', -50);
  assert.equal(draft.clip.pan, -0.5);
  assert.equal(b.pan, 0.25);
  assert.equal(s.undoStack.length, 0);
  assert.throws(draft.apply, /changed/);
});

test('MCP edits and reload preserve explicit master and pan, and clear overrides with null', async () => {
  const { app, p, s, a, b, c } = song();
  const result = await call(app, 'add_clips', { clips: [
    { type: 'audio', track: 0, start: 15, length: 2, sample: a.sampleId, mixer: 42, pan: -1 },
  ] });
  assert.equal(result.added[0].mixer, 42);
  assert.equal(result.added[0].pan, -1);
  const change = (patch) => call(app, 'update_clips', { clips: [{ id: b.id, ...patch }] });
  assert.equal((await change({ mixer: null, pan: 0 })).updated[0].mixer, undefined);
  assert.equal(clipMixer(p, b), 9);
  assert.equal(b.pan, undefined);
  await change({ mixer: 500, pan: -0.25 });
  const pat = s.addClip({ track: 0, start: 0, pat: s.currentPattern.id, len: 4 });
  const before = s.snapshot();
  for (const patch of [{ id: pat.id, mixer: 9 }, { id: a.id, mixer: 501 }, { id: a.id, pan: 1.01 }]) {
    await callFails(app, 'update_clips', { clips: [{ id: b.id, mixer: 0 }, patch] });
    assert.equal(s.snapshot(), before);
  }
  const result2 = await call(app, 'get_playlist');
  assert.equal(result2.clips.find((x) => x.id === c.id).mixer, 0);
  const raw = JSON.parse(s.serialize());
  raw.playlist.clips[0].mixer = -9;
  raw.playlist.clips[0].pan = 'hard';
  s.load(JSON.stringify(raw));
  const [aa, bb, cc] = s.project.playlist.clips;
  assert.equal(aa.mixer, undefined);
  assert.equal(aa.pan, 0);
  assert.equal(bb.mixer, 500);
  assert.equal(bb.pan, -0.25);
  assert.equal(cc.mixer, 0);
});
