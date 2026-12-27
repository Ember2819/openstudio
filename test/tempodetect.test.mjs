import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTempo, TempoTap, tempoRegion } from '../src/audio/tempodetect.js';
import { sourceRange } from '../src/audio/cliprange.js';
import { openClipDraft } from '../src/clipdraft.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

// Short test transients, including right-only and opposite polarity stereo.
function reference(bpm, { rate = 44100, seconds = 17, right = false, jitter = false, busy = false, delay = 0, skip = false } = {}) {
  const left = new Float32Array(Math.round(rate * seconds)), other = new Float32Array(left.length);
  for (let i = 0; i < seconds * bpm / 30; i++) {
    if ((i % 2 && !busy) || (skip && i % 10 === 4)) continue;
    const tick = delay + i * 30 / bpm + (jitter ? 0.009 * Math.sin(3.7 * i) : 0);
    const start = Math.round(tick * rate);
    for (let j = 0; j < 0.05 * rate && start + j < left.length; j++) {
      const x = (i % 2 ? 0.18 : 0.96) * Math.exp(-j / rate * 134) * Math.sin(j / rate * 800);
      other[start + j] = x;
      if (!right) left[start + j] = -x;
    }
  }
  return {
    sampleRate: rate, numberOfChannels: 2, length: left.length,
    duration: left.length / rate, getChannelData: (i) => i ? other : left,
  };
}
const close = (actual, expected, tolerance = 1e-5) => assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' vs ' + expected);

test('pulse estimates survive stereo cancellation, offbeats, missing hits and fractional BPM', async () => {
  for (const [bpm, options] of [
    [120, { seconds: 2 }], [90, { rate: 8000, right: true }], [54, { rate: 32000, skip: true }],
    [137.5, { delay: 0.15, busy: true }], [165, { rate: 48000, jitter: true, skip: true }],
  ]) {
    const result = await detectTempo(reference(bpm, options));
    close(result.bpm, bpm, options.jitter ? 0.35 : 0.08);
    assert.equal(result.candidates[0].bpm, result.bpm);
    assert.ok(result.onsets >= 4 && result.candidates.length <= 3);
  }
  const ambiguous = await detectTempo(reference(208), { near: 102 });
  assert.ok(ambiguous.candidates.some(({ bpm }) => Math.abs(bpm - 208) < 0.05));
  assert.ok(ambiguous.candidates.some(({ bpm }) => Math.abs(bpm - 104) < 0.05));
});

test('a constant tone, silence or a single transient does not imply a tempo', async () => {
  const audio = reference(0, { seconds: 3 });
  for (const buffer of [audio, reference(90, { seconds: 0.5 })]) {
    const r = await detectTempo(buffer);
    assert.equal(r.bpm, null);
    assert.deepEqual(r.candidates, []);
  }
  for (let i = 0; i < audio.length; i++) audio.getChannelData(0)[i] = Math.sin(2 * Math.PI * 220 * i / audio.sampleRate);
  assert.equal((await detectTempo(audio)).bpm, null);
  await assert.rejects(detectTempo(audio, { from: 2, to: 1 }), /range/);
});

test('analysis is cancellable and bounded to ninety seconds of the requested window', async () => {
  const audio = reference(115, { rate: 8000, seconds: 98 });
  const controller = new AbortController();
  const job = detectTempo(audio, { signal: controller.signal });
  controller.abort();
  await assert.rejects(job, { name: 'AbortError' });
  const result = await detectTempo(audio, { from: 2, to: 97 });
  assert.equal(result.from, 2);
  assert.equal(result.to, 92);
  assert.ok(result.truncated);
  close(result.bpm, 115, 0.1);
});

test('taps exclude accidental double strikes and a missed beat, then reset across a long pause', () => {
  const tap = new TempoTap();
  assert.equal(tap.tap(0), null);
  for (const ms of [500, 1000, 1040, 1500, 2500, 3000, 3500]) assert.equal(tap.tap(ms), 120);
  assert.equal(tap.tap(6800), null);
  assert.equal(tap.tap(7200), 150);
  for (let i = 0; i < 24; i++) tap.tap(7600 + i * 400);
  assert.equal(tap.intervals.length, 12);
  tap.reset();
  assert.equal(tap.bpm, null);
});

test('fit preserves reversed source frames and fades through both desktop draft and MCP update', async () => {
  const app = makeApp();
  const { store, transport } = app;
  const audio = reference(107.4, { seconds: 12 });
  const sampleId = store.addSample('Reference', new ArrayBuffer(4), audio);
  store.project.bpm = 120;
  store.project.timeSig = [3, 4];
  const clip = store.addClip({ type: 'audio', sampleId, start: 16, track: 1, offset: 8, len: 48, reverse: true, fadeIn: 3.5, fadeOut: 2 });
  const map = transport.songTempo;
  const range = sourceRange(clip, map);
  const before = store.snapshot();
  assert.deepEqual(tempoRegion(clip, map, audio), { from: 5, to: 11, seconds: 6 });
  const r = await call(app, 'detect_tempo', { clip: clip.id });
  close(r.bpm, 107.4, 0.08);
  close(r.bars, 6 * r.bpm / 180);
  assert.equal(r.from, 5);
  assert.equal(r.to, 11);
  const draft = await openClipDraft(app, clip);
  const stretch = { mode: 'stretch', bpm: 5 * store.barSteps * 15 / r.seconds };
  draft.change('tempoFit', stretch);
  assert.equal(draft.raw.len, 60);
  assert.equal(store.snapshot(), before);
  await call(app, 'update_clips', { clips: [{ id: clip.id, stretch, preserveSource: true }], expectedRevision: r.revision });
  assert.deepEqual(clip, draft.raw);
  const next = sourceRange(clip, map);
  for (const key of Object.keys(range)) close(next[key], range[key]);
  assert.match(await callFails(app, 'detect_tempo', { sample: sampleId, expectedRevision: r.revision }), /revision mismatch/);
  assert.match(await callFails(app, 'detect_tempo', { clip: clip.id, sample: sampleId }), /either/);
  store.undo();
  assert.equal(store.snapshot(), before);
});
