import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { captureSources, movePlan, copyClips } from '../src/clipedit.js';
import { Store } from '../src/state.js';
import { TempoMap } from '../src/tempo.js';
import { valueToNorm } from '../src/automation.js';
import { sourceRange, retimeAudio } from '../src/audio/cliprange.js';

function map(store = new Store()) {
  store.project.bpm = 120;
  const target = { kind: 'tempo' };
  const auto = store.addAutomation({ name: 'Ramp', target, value: valueToNorm(store, target, 72), len: 16 });
  auto.points[1].y = valueToNorm(store, target, 155);
  store.addClip({ type: 'auto', autoId: auto.id, start: 2, track: 2, len: 16 });
  store.emit('playlist');
  return new TempoMap(store, 'song');
}

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≈ ' + b);
const clip = { type: 'audio', sampleId: 1, start: 3.125, len: 10.25, offset: 5.4, reverse: true,
  pitch: 7.5, fadeIn: 2.5, fadeOut: 1.8 };

test('a short source has its actual nonzero length in steps, including at a tempo change', () => {
  const m = map();
  for (const t of [0, 1.999, 4.5, 8, 500]) {
    for (const seconds of [1 / 192000, 0.001, 0.016]) {
      const c = { ...clip, start: t, offset: 0, len: m.stepsForDuration(t, seconds) };
      close(sourceRange(c, m).to, seconds);
      const st = retimeAudio(c, m, { stretch: { mode: 'stretch', bpm: 60 } });
      assert.ok(st.len > 0);
      close(st.len * 0.25, seconds);
    }
  }
});

test('mode, BPM and location changes preserve the source window and fades on a ramp', () => {
  const m = map();
  const span = sourceRange(clip, m);
  assert.ok(span.from > m.timeAt(clip.start), 'the implied source start precedes song time zero');
  let edited = clip;
  for (const [start, stretch] of [[0, { mode: 'resample', bpm: 113.39 }], [11, { mode: 'stretch', bpm: 76.5 }], [1, null], [18, null], [2.25, null]]) {
    edited = retimeAudio(edited, m, { start, stretch });
    assert.equal(edited.start, start);
    assert.equal(edited.reverse, true);
    assert.equal(edited.pitch, clip.pitch);
    for (const [key, value] of Object.entries(sourceRange(edited, m))) close(span[key], value);
  }
  assert.equal(clip.offset, 5.4);
});

test('only an explicit refit resets the trims and it bounds fades to the new length', () => {
  const m = map();
  const c = retimeAudio(clip, m, { fit: 0.002, stretch: { mode: 'stretch', bpm: 120 } });
  assert.equal(c.offset, 0);
  assert.equal(c.len, 0.016);
  assert.equal(c.fadeIn, c.len);
  assert.equal(c.fadeOut, c.len);
  assert.throws(() => retimeAudio(clip, m, { fit: 0 }), /positive/);
  assert.throws(() => retimeAudio(clip, m, { stretch: { bpm: 0 } }), /tempo/);
});

test('MCP preserves edits across a stretch change on request, while exact step edits stay explicit', async () => {
  const app = makeApp();
  const { store } = app;
  store.project.bpm = 120;
  const sample = store.addSample('Hit', new ArrayBuffer(8), { duration: 3 });
  const c = store.addClip({ type: 'audio', track: 0, sampleId: sample, start: 8, offset: 4, len: 12, fadeOut: 4 });
  const update = (patch) => call(app, 'update_clips', { clips: [{ id: c.id, ...patch }] });
  await update({ preserveSource: true, stretch: { bpm: 60, mode: 'stretch' } });
  assert.deepEqual([c.offset, c.len, c.fadeOut], [2, 6, 2]);
  await update({ preserveSource: true, start: 1, stretch: null });
  assert.deepEqual([c.start, c.offset, c.len, c.fadeOut], [1, 4, 12, 4]);
  assert.equal(c.stretch, undefined);
  await update({ stretch: { bpm: 45, mode: 'resample' }, length: 0.004 });
  assert.deepEqual([c.offset, c.len, c.fadeOut], [4, 0.004, 0.004]);
  const before = store.snapshot();
  const bad = await callFails(app, 'update_clips', { clips: [{ id: c.id, length: 1, preserveSource: true }] });
  assert.match(bad, /Omit length/);
  assert.equal(store.snapshot(), before);
});

test('moving, copying and pasting through a tempo change keep a natural recording on the same source frames', () => {
  const m = map(), { store } = m;
  const audio = store.addClip({ ...clip, track: 1 });
  const tempo = store.project.playlist.clips[0];
  const expected = sourceRange(audio, m);
  const assertRange = (item) => {
    store.emit('playlist');
    for (const [key, value] of Object.entries(sourceRange(item, m))) close(expected[key], value);
  };
  const [copy] = copyClips(store, [audio], 40);
  assertRange(copy);
  assert.ok(copy.len > clip.len);
  const moved = movePlan(store, [audio, tempo], 21, 1);
  Object.assign(tempo, moved[1]);
  Object.assign(audio, moved[0]);
  assertRange(audio);
  const sources = captureSources(store, [audio], true);
  store.project.playlist.clips = [];
  store.emit('playlist');
  const [paste] = copyClips(store, [audio], -audio.start, 0, sources);
  assertRange(paste);
  const locked = { ...audio, stretch: { mode: 'resample', bpm: 90 } };
  assert.deepEqual(movePlan(store, [locked], 12)[0], { ...locked, start: locked.start + 12 });
});

test('a simultaneous MCP update resolves natural lengths after changing the tempo lane', async () => {
  const app = makeApp();
  const m = map(app.store);
  const audio = m.store.addClip({ ...clip, track: 1 });
  const tempo = m.store.project.playlist.clips[0];
  const expected = sourceRange(audio, m);
  await call(app, 'update_clips', { clips: [
    { id: audio.id, preserveSource: true, start: 8 },
    { id: tempo.id, mute: true },
  ] });
  for (const [key, value] of Object.entries(sourceRange(audio, m))) close(expected[key], value);
});

test('an agent can prepare a stretched clip pair and crossfade it in a single reversible edit', async () => {
  const app = makeApp();
  const { store } = app;
  const sample = store.addSample('Take', new ArrayBuffer(8));
  const before = store.snapshot();
  const edits = [
    { tool: 'add_clips', as: 'takes', arguments: { clips: [
      { type: 'audio', sample, track: 0, start: 2.5, offset: 1, stretch: { mode: 'stretch', bpm: 90 },
        fadeIn: 2, fadeInCurve: 'smooth', fadeInTension: 0.3, reverse: true, pitch: 1.25 },
      { type: 'audio', sample, track: 1, start: 10.125, length: 7, gain: 0.7 },
    ] } },
    { tool: 'edit_clips', arguments: { action: 'crossfade', tension: 0.5, ids: [
      { $ref: 'takes.added.1.id' }, { $ref: 'takes.added.0.id' },
    ] } },
  ];
  const draft = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(store.snapshot(), before);
  const result = await call(app, 'apply_edits', { edits, expectedRevision: draft.revision });
  assert.deepEqual(result.results, draft.results);
  const [left, right] = result.results[1].value.updated;
  assert.equal(result.results[1].value.overlap, 3.375);
  assert.deepEqual([left.length, left.pitch, left.reverse, left.fadeInCurve, left.fadeInTension], [11, 1.25, true, 'smooth', 0.3]);
  assert.deepEqual([left.fadeOut, left.fadeOutCurve, left.fadeOutTension], [3.375, 'equalPower', -0.5]);
  assert.deepEqual([right.fadeIn, right.fadeInCurve, right.fadeInTension], [3.375, 'equalPower', 0.5]);
  assert.equal(right.gain, 0.7);
  assert.equal(store.undoStack.length, 1);
  assert.ok(store.undo());
  assert.equal(store.snapshot(), before);
});

test('crossfade and clip shape errors are specific and keep the session unchanged', async () => {
  const app = makeApp();
  const { store } = app;
  const sample = store.addSample('Take', new ArrayBuffer(8));
  const a = store.addClip({ type: 'audio', sampleId: sample, track: 0, start: 0, len: 12 });
  const b = store.addClip({ type: 'audio', sampleId: sample, track: 0, start: 12, len: 12 });
  const before = store.snapshot();
  assert.match(await callFails(app, 'edit_clips', { ids: [a.id, b.id], action: 'crossfade' }), /overlapping/);
  assert.match(await callFails(app, 'update_clips', { clips: [{ id: a.id, fadeInCurve: 'smooth' }] }), /positive fadeIn/);
  assert.match(await callFails(app, 'add_clips', { clips: [{ type: 'audio', sample, start: 0, track: 2, offset: 128 }] }), /beyond/);
  assert.match(await callFails(app, 'add_clips', { clips: [{ type: 'pattern', pattern: store.currentPattern.id, start: 0, track: 2, pitch: 2 }] }), /audio/);
  assert.equal(store.snapshot(), before);
  assert.equal(store.undoStack.length, 0);
});
