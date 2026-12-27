import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { renderPlan } from '../src/audio/render-plan.js';

function setup() {
  const store = new Store();
  const part = store.currentPattern;
  const ch = store.addChannel({ type: 'sampler', name: 'Tines', mixer: 5, sampleId: 10 });
  store.addNote(part, ch.id, { s: 0, p: 60, l: 1 });
  const other = store.addChannel({ type: 'sampler', name: 'Keys', mixer: 6, sampleId: 12 });
  other.zones = [{ sampleId: 13 }, { sampleId: 14 }];
  store.addNote(part, other.id, { s: 2, p: 60, l: 1 });
  const pattern = store.addClip({ track: 1, start: 8, len: 16, pat: part.id });
  const clip = store.addClip({ type: 'audio', track: 2, start: 0, len: 12, sampleId: 15 });
  store.project.playlist.tracks[2].mixer = 8;
  store.project.mode = 'song';
  return { store, ch, other, pattern, clip };
}

test('render passes prepare only samples belonging to the scope, overlap and selected clips', () => {
  const { store, clip, pattern } = setup();
  const samples = (from, to, ids) => [...renderPlan(store, from, to, ids && new Set(ids)).samples].sort();
  assert.deepEqual(samples(0, 8), [15]);
  assert.deepEqual(samples(12, 16), [10, 13, 14]);
  assert.deepEqual(samples(10, 13), [10, 13, 14, 15]);
  assert.deepEqual(samples(10, 13, [clip.id]), [15]);
  assert.deepEqual(samples(10, 13, [pattern.id]), [10, 13, 14]);
  assert.deepEqual(samples(24, 40), []);
  store.project.mode = 'pattern';
  assert.deepEqual(samples(0, 4), [10, 13, 14]);
});

test('an isolated pass retains the whole downstream path including keys, and ignores disconnected returns', () => {
  const { store, ch } = setup();
  const m = store.project.mixer;
  m[5].sends = { 9: 0.6 };
  m[9].sends = { 10: 0.3 };
  m[12].fx[0] = { type: 'vocoder', on: true, params: { source: 9 } };
  m[12].sends = { 16: 0.7 };
  m[14].fx[1] = { type: 'sidechain', on: true, params: { source: 16 } };
  m[15].sends = { 9: 0.1 };
  m[11].fx[1] = { type: 'vocoder', on: false, params: { source: 10 } };
  const plan = renderPlan(store.renderCopy({ solo: ch.id }), 8, 16);
  assert.deepEqual(plan.samples, new Set([10]));
  assert.deepEqual(plan.channels, new Set([ch.id]));
  assert.deepEqual(plan.tracks, new Set([0, 5, 9, 10, 12, 16, 14]));
  assert.equal(plan.routing.keys.get('12:0'), 9);
});

test('rendering respects playlist and channel mutes and solos, including fully silent parts', () => {
  const { store, ch, other, clip } = setup();
  const plan = () => renderPlan(store, 0, 16);
  store.project.playlist.tracks[2].solo = true;
  assert.deepEqual(plan().tracks, new Set([0, 8]));
  store.project.playlist.tracks[2].solo = false;
  clip.mute = true;
  ch.mute = true;
  assert.deepEqual(plan().tracks, new Set([0, 6]));
  store.currentPattern.notes[other.id][0].m = true;
  assert.deepEqual(plan().tracks, new Set([0]));
  assert.equal(plan().samples.size, 0);
});
