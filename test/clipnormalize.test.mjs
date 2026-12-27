import test from 'node:test';
import assert from 'node:assert/strict';
import { clipLevels } from '../src/audio/clipnormalize.js';
import { MAX_CLIP_GAIN, clipGain } from '../src/audio/clipgain.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { Store } from '../src/state.js';

function fixture() {
  const app = makeApp();
  const { store } = app;
  store.project.bpm = 120;
  const data = [new Float32Array(8000), new Float32Array(8000)];
  data[0][999] = 1;
  data[1][1000] = -0.125;
  data[0][1999] = 0.0625;
  data[1][2000] = 0.875;
  data[1][6000] = 0.5;
  const buffer = { duration: 1, length: 8000, sampleRate: 8000, numberOfChannels: 2, getChannelData: (i) => data[i] };
  const sampleId = store.addSample('Takes', new ArrayBuffer(2), buffer);
  const add = (opts) => store.addClip({ type: 'audio', sampleId, start: 0, offset: 1, track: 1, len: 1, ...opts });
  const left = add({ gain: 0.25, fadeIn: 1 });
  const right = add({ gain: 0.125, reverse: true, track: 2, stretch: { mode: 'resample', bpm: 120 } });
  return { app, store, left, right, buffer, data, sampleId, ids: [left.id, right.id] };
}

test('normalizing uses both channels but excludes the first frame beyond either trim', async () => {
  const { app, left, right } = fixture();
  const rows = await clipLevels(app, [left, right], { peakDb: 0 });
  assert.deepEqual(rows.map(({ peak, gain }) => [peak, gain]), [[0.125, 8], [0.5, 2]]);
  assert.equal(left.gain, 0.25);
  assert.equal(right.gain, 0.125);
  const grouped = await clipLevels(app, [left, right], { together: true, peakDb: 0 });
  assert.deepEqual(grouped.map((row) => row.gain), [4, 2]);
});

test('group normalization respects the gain ceiling without breaking the existing balance', async () => {
  const { app, left, right, data } = fixture();
  data[0].fill(0.001);
  data[1].fill(0);
  const [l, r] = await clipLevels(app, [left, right], { together: true });
  assert.equal(l.gain, MAX_CLIP_GAIN);
  assert.equal(l.gain / r.gain, left.gain / right.gain);
  assert.equal(clipGain(50), MAX_CLIP_GAIN);
  assert.equal(clipGain(-96), 0);
  assert.equal(clipGain(0), 1);
});

test('a silent selection or changed project cannot create a partial edit', async () => {
  const { app, store, left, right, sampleId, buffer } = fixture();
  left.gain = right.gain = 0;
  await assert.rejects(clipLevels(app, [left, right], { together: true }), /no audible signal/);
  store.samples.get(sampleId).buffer = null;
  app.engine.ensureSample = async () => { store.project.name = 'Another edit'; return buffer; };
  await assert.rejects(clipLevels(app, [left]), /project changed/);
  assert.equal(left.gain, 0);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(clipLevels({ ...app, signal: ctrl.signal }, [right]), { name: 'AbortError' });
});

test('MCP reports scaled peaks, keeps dry runs isolated and reloads high gains', async () => {
  const { app, store, ids } = fixture();
  const before = store.snapshot();
  const args = { action: 'normalize', peakDb: 0, ids };
  const edits = [{ tool: 'edit_clips', arguments: args }];
  const draft = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(store.snapshot(), before);
  const result = await call(app, 'apply_edits', { edits, expectedRevision: draft.revision });
  assert.deepEqual(result.results, draft.results);
  assert.deepEqual(result.results[0].value.updated.map((r) => r.peak), [1, 1]);
  const reloaded = new Store();
  reloaded.load(store.serialize());
  assert.deepEqual(reloaded.project.playlist.clips.map((c) => c.gain), [8, 2]);
  store.undo();
  assert.equal(store.snapshot(), before);
  assert.match(await callFails(app, 'edit_clips', { ...args, action: 'mute' }), /normalize only/);
  assert.match(await callFails(app, 'edit_clips', { ...args, peakDb: 12 }), /peakDb/);
  assert.equal(store.snapshot(), before);
});
