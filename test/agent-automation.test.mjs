import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

const target = { kind: 'mixer', param: 'pan', track: 3 };
const settings = { target, points: [
  { step: 0, value: -1, curve: 'pulse', cycles: 3 },
  { step: 8, value: 1, curve: 'smooth', tension: -0.35 },
  { step: 16, value: -0.0000034 },
] };

test('a paged read samples the original curve and reports stable indices, source offsets and lane mutes', async () => {
  const app = makeApp(), { store } = app;
  const a = await call(app, 'create_automation', settings);
  const id = a.id;
  assert.equal(a.points[2].step, 16);
  assert.ok(Math.abs(a.points[2].value + 0.0000034) < 1e-15);
  assert.deepEqual(a.range, { min: -1, max: 1 });
  assert.equal(a.clips[0].offset, 0);
  store.addClip({ type: 'auto', track: 5, autoId: a.id, start: 30, offset: 3.25, len: 2.5 });
  store.project.playlist.tracks[5].mute = true;
  assert.match(await callFails(app, 'get_automation', { id, expectedRevision: a.revision }), /revision/);
  await call(app, 'edit_automation', { id, action: 'insert', step: 8, value: 0.75, curve: 'sine', tension: 0.75 });
  const page = await call(app, 'get_automation', { id, from: 8, to: 16, limit: 1, at: [0, 1.6, 3.2, 4.8, 8, 18] });
  assert.deepEqual(page.samples.slice(0, 5).map((p) => p.value), [-1, 1, -1, 1, 0.75]);
  assert.equal(page.samples[5].value, a.points[2].value);
  assert.deepEqual(page.page, { offset: 0, returned: 1, total: 2, nextOffset: 1 });
  assert.equal(page.points[0].index, 1);
  assert.equal(page.clips[1].offset, 3.25);
  assert.equal(page.clips[1].trackMuted, true);
  const end = await call(app, 'get_automation', { id, from: 8, to: 16, limit: 1, offset: page.page.nextOffset, expectedRevision: page.revision });
  assert.deepEqual(end.points[0], { index: 2, step: 8, value: 0.75, normalized: 0.875, curve: 'sine', tension: 0.75 });
  assert.equal(end.page.nextOffset, null);
  const past = await call(app, 'get_automation', { id, offset: 99 });
  assert.equal(past.page.returned, 0);
  assert.deepEqual(past.points, []);
});

test('edit_automation preserves sub-millistep precision, trimmed bends and all unaffected clips', async () => {
  const app = makeApp();
  const { id, revision } = await call(app, 'create_automation', settings);
  const at = [8.333333, 10.0000054, 11, 14.5, 15.5];
  const original = await call(app, 'get_automation', { id, at });
  const edit = (opts) => call(app, 'edit_automation', { id, ...opts });
  const split = await edit({ action: 'insert', step: at[1], expectedRevision: revision, expectedPoints: 3 });
  assert.equal(split.insertedIndex, 2);
  assert.equal(split.points[2].step, at[1]);
  assert.equal(split.points[2].window[0], split.points[1].window[1]);
  const after = await call(app, 'get_automation', { id, at });
  for (const [i, p] of after.samples.entries()) assert.ok(Math.abs(p.value - original.samples[i].value) < 1e-12);
  const moved = await edit({ action: 'move', indices: [2], slide: true, deltaSteps: 1.25 });
  assert.equal(moved.points[2].step, at[1] + 1.25);
  assert.equal(moved.length, 17.25);
  assert.equal(moved.clips[0].length, 17.25);
  const set = await edit({ action: 'set', indices: [2], value: 0.25, curve: 'stairs', cycles: 7 });
  assert.equal(set.points[1].window, undefined);
  assert.equal(set.points[2].cycles, 7);
  assert.equal(set.points[2].tension, undefined);
  assert.equal(set.points[2].value, 0.25);
  const inverted = await edit({ action: 'invert', indices: [2] });
  assert.equal(inverted.points[2].value, -0.25);
  const removed = await edit({ action: 'remove', indices: [2] });
  assert.equal(removed.pointCount, 3);
  const stretched = await edit({ action: 'stretch', length: 0.75 });
  assert.equal(stretched.clips[0].length, 0.75);
  assert.equal(stretched.points[1].step, 8 / 17.25 * 0.75);
  const flat = await edit({ action: 'flatten', value: 0 });
  assert.deepEqual(flat.points.map((p) => [p.step, p.value]), [[0, 0], [0.75, 0]]);
  app.store.undo();
  assert.deepEqual((await call(app, 'get_automation', { id })).points, stretched.points);
});

test('invalid point and shape changes leave the project and undo stack untouched', async () => {
  const app = makeApp(), { store } = app;
  const { id } = await call(app, 'create_automation', settings);
  const snapshot = store.snapshot(), count = store.undoStack.length;
  for (const args of [
    { action: 'insert', step: 17 }, { action: 'insert', step: 4, curve: 'hold' },
    { action: 'move', indices: [1], deltaSteps: -9 }, { action: 'move', indices: [0, 2], deltaLevel: -0.05 },
    { action: 'set', indices: [0], tension: 0.1 }, { action: 'set', indices: [1], cycles: 5 },
    { action: 'set', indices: [1], step: 7, value: 1 }, { action: 'set', indices: [2], curve: 'hold' },
    { action: 'remove' }, { action: 'remove', indices: [0, 1] }, { action: 'invert', expectedPoints: 4 },
    { action: 'flatten', expectedRevision: 'stale' }, { action: 'stretch' },
  ]) assert.ok(await callFails(app, 'edit_automation', { id, ...args }));
  for (const shape of [{ curve: 'sine', cycles: 4 }, { curve: 'pulse', tension: -1 }, { curve: 'pulse', cycles: 33 }])
    assert.ok(await callFails(app, 'update_automation', { id, points: [{ step: 0, value: 0, ...shape }] }));
  assert.equal(store.snapshot(), snapshot);
  assert.equal(store.undoStack.length, count);
});

test('automation batch supports refs, preview, failure rollback and one-step undo', async () => {
  const app = makeApp();
  const snapshot = app.store.snapshot();
  const id = { $ref: 'lane.id' };
  const edits = [
    { tool: 'create_automation', arguments: settings, as: 'lane' },
    { tool: 'edit_automation', arguments: { id, action: 'insert', step: 10 }, as: 'mid' },
    { tool: 'edit_automation', arguments: { id, action: 'set', indices: [{ $ref: 'mid.insertedIndex' }], curve: 'wave', cycles: 3 } },
  ];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(app.store.snapshot(), snapshot);
  assert.equal(preview.results[2].value.points[2].cycles, 3);
  const invalid = { tool: 'edit_automation', arguments: { id, action: 'invert', expectedRevision: preview.revision } };
  assert.match(await callFails(app, 'apply_edits', { edits: [...edits, invalid] }), /entire apply_edits/);
  assert.equal(app.store.snapshot(), snapshot);
  const result = await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.equal(result.applied, true);
  assert.equal(app.store.project.automations[0].points[2].cycles, 3);
  app.store.undo();
  assert.equal(app.store.snapshot(), snapshot);
});
