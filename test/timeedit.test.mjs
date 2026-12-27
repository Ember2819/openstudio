import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { Store } from '../src/state.js';
import { groupClips, addMarker } from '../src/playlistops.js';
import { clipSegment } from '../src/clipedit.js';
import { editTime, changeLoop } from '../src/timeedit.js';
import { sourceRange } from '../src/audio/cliprange.js';
import { valueToNorm } from '../src/automation.js';
import { TempoMap } from '../src/tempo.js';
import { MAX_STEP } from '../src/timeline.js';

function session(store = new Store()) {
  const p = store.project;
  const pat = store.currentPattern.id;
  const a = store.addClip({ pat, start: 0, track: 1, offset: 15, len: 48 });
  const b = store.addClip({ pat, start: 7, track: 2, len: 5, mute: true });
  groupClips(store, [a, b]);
  store.addClip({ pat, start: 12, track: 3, len: 4 });
  for (const step of [2, 4, 8, 12]) addMarker(store, step, 'Section ' + step);
  p.loop = { start: 4, end: 12 };
  return store;
}

const spans = (p, lane) => p.playlist.clips.filter((c) => c.track === lane)
  .map((c) => [c.start, c.len, c.offset]);
const positions = (p) => p.markers.map((m) => m.step);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≈ ' + b);

test('duplicate copies only the selected part of each clip and retains independent groups and marker labels', () => {
  const store = session(), p = store.project;
  const [a, b, c] = p.playlist.clips;
  const before = store.snapshot();
  const result = editTime(store, 'duplicate', 4, 12);
  assert.equal(result.split, 1);
  assert.equal(result.moved, 2);
  assert.deepEqual(spans(p, 1), [[0, 12, 15], [12, 8, 3], [20, 36, 11]]);
  assert.deepEqual(spans(p, 2), [[7, 5, 0], [15, 5, 0]]);
  assert.deepEqual(spans(p, 3), [[20, 4, 0]]);
  const [a1, ac, a2, b1, bc, c1] = p.playlist.clips;
  assert.deepEqual([a1.id, b1.id, c1.id], [a.id, b.id, c.id]);
  assert.deepEqual(result.copies, [ac.id, bc.id]);
  assert.equal(new Set(p.playlist.clips.map((c) => c.id)).size, 6);
  assert.equal(bc.mute, true);
  assert.equal(ac.group, bc.group);
  assert.notEqual(ac.group, a.group);
  assert.equal(a2.group, a.group);
  assert.deepEqual(positions(p), [2, 4, 8, 12, 16, 20]);
  assert.equal(p.markers[3].name, 'Section 4');
  assert.equal(new Set(p.markers.map((m) => m.id)).size, 6);
  assert.deepEqual(p.loop, { start: 12, end: 20 });
  const after = store.snapshot();
  assert.equal(store.undoStack.length, 1);
  store.undo();
  assert.equal(store.snapshot(), before);
  store.redo();
  assert.equal(store.snapshot(), after);
});

test('delete closes a range through all tracks and only drops markers inside the cut', () => {
  const store = session(), p = store.project;
  const result = editTime(store, 'delete', 4, 12);
  assert.equal(result.removed, 1);
  assert.equal(result.markerChanges, 3);
  assert.deepEqual(spans(p, 1), [[0, 4, 15], [4, 36, 11]]);
  assert.deepEqual(spans(p, 2), []);
  assert.deepEqual(spans(p, 3), [[4, 4, 0]]);
  assert.deepEqual(positions(p), [2, 4]);
  assert.equal(p.markers[1].name, 'Section 12');
  assert.equal(p.loop, null);
  assert.deepEqual(changeLoop({ start: 1, end: 19 }, 'delete', 4, 12), { start: 1, end: 11 });
  assert.deepEqual(changeLoop({ start: 5, end: 19 }, 'delete', 4, 12), { start: 4, end: 11 });
  assert.equal(changeLoop({ start: 5, end: 11 }, 'delete', 4, 12), null);
});

test('insert keeps the gap selected and preserves pattern phase at fractional boundaries', () => {
  const store = session(), p = store.project;
  p.loop = { start: 4.25, end: 7.75 };
  editTime(store, 'insert', 4.25, 7.75);
  assert.deepEqual(p.loop, { start: 4.25, end: 7.75 });
  assert.deepEqual(spans(p, 1), [[0, 4.25, 15], [7.75, 43.75, 3.25]]);
  assert.deepEqual(positions(p), [2, 4, 11.5, 15.5]);
  assert.deepEqual(changeLoop({ start: 2, end: 4 }, 'insert', 4, 8), { start: 2, end: 4 });
  assert.deepEqual(changeLoop({ start: 4, end: 9 }, 'insert', 4, 8), { start: 8, end: 13 });
  assert.deepEqual(changeLoop({ start: 1, end: 9 }, 'insert', 4, 8), { start: 1, end: 13 });
});

test('inserting and closing a hole across a tempo ramp retains reverse trims and unfinished fades', () => {
  const store = new Store(), p = store.project;
  const map = new TempoMap(store, 'song');
  const target = { kind: 'tempo' };
  const auto = store.addAutomation({ name: 'Rise', target, len: 32, value: valueToNorm(store, target, 65) });
  auto.points[1].y = valueToNorm(store, target, 173);
  store.addClip({ type: 'auto', autoId: auto.id, track: 0, start: 0, len: 32 });
  const sampleId = store.addSample('Tape', new ArrayBuffer(8), { duration: 22 });
  const take = store.addClip({ type: 'audio', track: 1, start: 2.125, offset: 4.75, len: 21, reverse: true,
    fadeIn: 12, fadeOut: 8, sampleId });
  const speeds = Array.from({ length: 40 }, (_, i) => map.bpm(i));
  const cut = 9.25;
  const a = clipSegment(store, take, 0, cut, map), b = clipSegment(store, take, cut, Infinity, map);
  const expected = [sourceRange(a, map), sourceRange(b, map)];
  const compare = () => {
    const audio = p.playlist.clips.filter((c) => c.type === 'audio');
    assert.equal(audio.length, 2);
    assert.ok(audio[0].fadeInRange[1] < 1);
    assert.equal(audio[0].fadeInRange[1], audio[1].fadeInRange[0]);
    audio.forEach((c, i) => {
      assert.equal(c.reverse, true);
      const got = sourceRange(c, map);
      for (const field in got) close(got[field], expected[i][field]);
    });
  };
  editTime(store, 'insert', cut, cut + 8);
  assert.deepEqual(spans(p, 0), [[0, 9.25, 0], [17.25, 22.75, 9.25]]);
  compare();
  for (let i = 10; i < speeds.length; ++i) close(map.bpm(i + 8), speeds[i]);
  editTime(store, 'delete', cut, cut + 8);
  compare();
  for (let i = 0; i < speeds.length; ++i) close(map.bpm(i), speeds[i]);
});

test('decimal grid boundaries cannot leave microscopic extra clips', () => {
  const store = new Store(), p = store.project, pat = store.currentPattern.id;
  store.addClip({ track: 0, pat, start: 0.1, len: 0.2 });
  store.addClip({ track: 1, pat, start: 0.3, len: 2 });
  addMarker(store, 0.3, 'Start');
  editTime(store, 'insert', 0.3, 1.3);
  assert.equal(p.playlist.clips.length, 2);
  assert.deepEqual(spans(p, 0), [[0.1, 0.2, 0]]);
  assert.deepEqual(spans(p, 1), [[1.3, 2, 0]]);
  editTime(store, 'delete', 0, 1.1 + 0.2);
  assert.deepEqual(positions(p), [0]);
  assert.deepEqual(spans(p, 1), [[0, 2, 0]]);
});

test('invalid, empty and overflowing changes leave the live arrangement and history alone', () => {
  const store = session();
  store.addClip({ pat: store.currentPattern.id, track: 3, start: MAX_STEP - 4, len: 2 });
  const before = store.snapshot();
  for (const args of [['paste', 1, 5], ['delete', 2, 1], ['insert', 2, 2], ['insert', -1, 3],
    ['duplicate', 4, 12], ['insert', 1, 8], ['duplicate', MAX_STEP - 7, MAX_STEP]]) {
    assert.throws(() => editTime(store, ...args));
    assert.equal(store.snapshot(), before);
    assert.equal(store.undoStack.length, 0);
  }
});

test('MCP can preview, guard and commit a range edit and rejects edits during capture', async () => {
  const app = makeApp(), store = session(app.store);
  const before = store.snapshot();
  const args = { action: 'duplicate', start: 4, end: 12 };
  const edits = [{ tool: 'edit_time', arguments: args }];
  const draft = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(draft.results[0].value.copies.length, 2);
  assert.equal(store.snapshot(), before);
  const result = await call(app, 'apply_edits', { edits, expectedRevision: draft.revision });
  assert.deepEqual(draft.results, result.results);
  assert.match(await callFails(app, 'apply_edits', { edits, expectedRevision: draft.revision }), /revision mismatch/);
  assert.ok(store.undo());
  assert.equal(store.snapshot(), before);
  app.recorder = { capturing: true };
  assert.match(await callFails(app, 'edit_time', args), /recording/);
  assert.equal(store.snapshot(), before);
});
