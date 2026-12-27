import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { exportBuffer, exportPlan, exportStore, renderOptions } from '../src/audio/export.js';
import { valueToNorm } from '../src/automation.js';

function song() {
  const store = new Store();
  store.project.mode = 'pattern';
  store.project.bpm = 120;
  store.addClip({ pat: store.currentPattern.id, start: 0, len: 24, track: 0 });
  const target = { kind: 'tempo' };
  const slow = store.addAutomation({ name: 'Slow', target, value: valueToNorm(store, target, 60), len: 4 });
  store.addClip({ type: 'auto', autoId: slow.id, start: 4, len: 4, track: 1 });
  store.project.loop = { start: 2.5, end: 6.25 };
  return store;
}

test('a playlist loop selected from Pattern uses song tempo and fractional endpoints', () => {
  const store = song();
  const options = { scope: 'loop', sampleRate: 48000, tailMode: 'wrap', tail: 1.5 };
  const p = exportPlan(store, options);
  assert.equal(p.mode, 'song');
  assert.equal(p.frames, 36000);
  assert.equal(p.seconds, 0.75);
  assert.equal(p.tailFrames, 72000);
  assert.equal(p.frameCount, 108288);
  assert.equal(renderOptions(p).until, 0.75);
  assert.equal(exportPlan(store, { ...options, scope: 'pattern', range: store.project.loop }).frames, 22500);
  assert.equal(exportPlan(store, { ...options, tailMode: 'leave' }).frames, 108000);
  assert.equal(exportPlan(store, { ...options, tailMode: 'cut', limiter: false }).frameCount, p.frames);
  assert.equal(store.project.mode, 'pattern');
});

test('bypass options affect only the render and keep insert and master choices independent', () => {
  const store = song();
  const [master, insert] = store.project.mixer;
  for (const track of [master, insert]) track.fx[2] = { type: 'delay', on: true, params: {} };
  const before = store.snapshot();
  for (const insertEffects of [true, false]) {
    const plan = exportPlan(store, { scope: 'song', insertEffects, masterEffects: !insertEffects });
    const copy = exportStore(store, plan, store.selectedChannel.id);
    assert.equal(copy.project.mode, 'song');
    assert.equal(copy.project.mixer[0].fx[2].on, !insertEffects);
    assert.equal(copy.project.mixer[1].fx[2].on, insertEffects);
    assert.equal(copy.selectedChannel.solo, true);
  }
  assert.equal(store.snapshot(), before);
});

test('reject contradictory settings and empty or unbounded regions before allocating audio', () => {
  const store = song();
  for (const options of [
    { range: { start: 5, end: 5 } }, { range: { start: -1, end: 16 } },
    { range: { start: 0, end: 17 } }, { range: { start: 25, end: 30 }, scope: 'song' },
    { range: { start: 2, end: 8 }, scope: 'loop' }, { range: { end: 2 ** 30 }, scope: 'song' },
    { bits: 32, dither: true }, { format: 'flac', bits: 32 }, { format: 'mp3', bits: 24 },
    { format: 'mp3', bitrate: 123 }, { bitrate: 256 }, { format: 'aiff' }, { tail: 21 },
    { sampleRate: NaN }, { sampleRate: 0 }, { tailMode: 'crop' }, { scope: 'missing' },
  ]) assert.throws(() => exportPlan(store, options), undefined, JSON.stringify(options));
  store.project.loop = null;
  assert.throws(() => exportPlan(store, { scope: 'loop' }), /loop/);
});

function pair(left, right = left) {
  const channels = [Float32Array.from(left), Float32Array.from(right)];
  return { getChannelData: (c) => channels[c] };
}

test('wrapping sums every pass of a long release and trims latency only on the master', async () => {
  const p = { frames: 3, latency: 2, tailMode: 'wrap', sampleRate: 48000, tailFrames: 5 };
  const data = [1, 2, 3, 10, 20, 30, 100, 200];
  for (const master of [true, false]) {
    const raw = pair(master ? [0, 0, ...data] : [...data, 0, 0]);
    const out = await exportBuffer(raw, p, { master });
    assert.deepEqual([...out.getChannelData(1)], [111, 222, 33]);
    assert.equal(out.length, 3);
  }
});

test('a wrapped transient respects the master ceiling and preserves stereo balance', async () => {
  const p = { frames: 3, latency: 0, tailMode: 'wrap', sampleRate: 48000, tailFrames: 1, limiter: true };
  const limit = Math.fround(10 ** (-2 / 20));
  for (const [master, limiter, peak] of [[true, true, limit], [true, false, 1], [false, true, 1]]) {
    const raw = pair([0.5, 0, 0, 0.5], [0, 0.5, 0, 0.25]);
    const out = await exportBuffer(raw, { ...p, limiter }, { master });
    assert.deepEqual([...out.getChannelData(0)], [peak, 0, 0]);
    assert.deepEqual([...out.getChannelData(1)], [peak / 4, peak / 2, 0]);
  }
});

test('a long wrap yields to cancellation before encoding', async () => {
  const ctl = new AbortController();
  const raw = pair(new Float32Array(600100));
  const p = { frames: 100, latency: 0, tailFrames: 600000, tailMode: 'wrap', sampleRate: 44100 };
  const result = exportBuffer(raw, p, { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(result, { name: 'AbortError' });
});
