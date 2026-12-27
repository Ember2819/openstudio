import test from 'node:test';
import assert from 'node:assert/strict';
import { copyRows, moveChannels, pasteRows, routeChannels } from '../src/channelbatch.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('rack order determines routes, keeping named strips, explicit pad outputs and linked controls', () => {
  const { store: s } = makeApp();
  const p = s.project;
  const kit = s._addChannel({ name: 'Pads', type: 'pads' });
  kit.pads[0].mixer = 10;
  p.mixer[7].name = 'Shared bus';
  p.mixer[7].sends[6] = 0.7;
  p.controllerLinks.push({ target: { kind: 'mixer', track: 9, param: 'vol' } });
  const before = s.snapshot();
  const routes = routeChannels(s, [kit.id, 3, 1], 'free', null, true);
  assert.deepEqual(routes.map((r) => [r.channel, r.mixer]), [[1, 5], [3, 8], [kit.id, 11]]);
  assert.equal(p.mixer[5].name, 'Kick');
  assert.equal(p.selected.mixer, 5);
  assert.equal(kit.pads[0].mixer, 10);
  assert.equal(s.undoStack.length, 1);
  s.undo();
  assert.equal(s.snapshot(), before);
  const result = routeChannels(s, [3, 1, 2], 'consecutive', 6);
  assert.deepEqual(result.map((r) => r.mixer), [6, 7, 8]);
  assert.equal(s.project.mixer[7].name, 'Shared bus');
  assert.equal(s.project.mixer[7].sends[6], 0.7);
  assert.equal(s.project.mixer[8].name, 'Hat');
  routeChannels(s, [1, 2], 'together', 0);
  routeChannels(s, [1, 2], 'together', 0);
  assert.equal(s.undoStack.length, 2);
  assert.equal(s.project.mixer[0].name, 'Master');
});

test('a short bank or bad destination rejects the entire group without touching history', () => {
  const { store: s } = makeApp();
  const last = s.project.mixer.length - 1;
  s.project.mixer.slice(1, last).forEach((m) => { m.mute = true; });
  const before = s.snapshot();
  for (const args of [[[1, 2], 'free'], [[1, 2], 'consecutive', last], [[1], 'consecutive', 0],
    [[1, 1], 'together', 1], [[99], 'free'], [[1], 'free', 2], [[1], 'together', 1.2]]) {
    assert.throws(() => routeChannels(s, ...args));
    assert.equal(s.snapshot(), before);
  }
  assert.equal(s.undoStack.length, 0);
  assert.equal(s.dirty, false);
});

test('agent routing shares validation, previews and stale guards with the rest of the mixer', async () => {
  const app = makeApp();
  const { store } = app;
  const args = { channels: ['Snare', 'Clap'], mode: 'consecutive', track: 10 };
  const batch = { edits: [{ tool: 'route_channels', arguments: args }] };
  const before = store.snapshot();
  const dry = await call(app, 'apply_edits', { ...batch, dryRun: true });
  assert.equal(store.snapshot(), before);
  const done = await call(app, 'apply_edits', { ...batch, expectedRevision: dry.revision });
  assert.deepEqual(done.results[0].value.routes, dry.results[0].value.routes);
  assert.equal(store.channel(2).mixer, 10);
  assert.equal(store.channel(4).mixer, 11);
  assert.match(await callFails(app, 'route_channels', { ...args, expectedRevision: dry.revision }), /changed/);
  assert.match(await callFails(app, 'route_channels', { ...args, channels: [1, 'Kick'] }), /distinct/);
  assert.equal(store.undoStack.length, 1);
  store.undo();
  assert.equal(store.snapshot(), before);
});

test('moving separated rows up or down is stable, reversible and stops at the edge', () => {
  const { store } = makeApp();
  const ids = () => store.project.channels.map((c) => c.id);
  const from = store.snapshot();
  assert.equal(moveChannels(store, [1, 3], -1), false);
  assert.equal(moveChannels(store, [3, 1], 1), true);
  assert.deepEqual(ids(), [2, 1, 4, 3]);
  assert.equal(moveChannels(store, [3, 1], 1), false);
  assert.equal(store.undoStack.length, 1);
  assert.equal(moveChannels(store, [1, 3], -1), true);
  assert.equal(store.snapshot(), from);
  moveChannels(store, [3, 2], -1);
  assert.deepEqual(ids(), [2, 3, 1, 4]);
  store.undo();
  assert.equal(store.snapshot(), from);
});

test('rack clipboard preserves per-note data, never shares notes and rejects a mismatched selection', () => {
  const { store } = makeApp();
  const part = store.currentPattern;
  part.notes[1] = [{ p: 62, s: 3.25, l: 4.5, v: 0.8, fine: 122, pan: 0.2, mx: -0.4, m: true },
    { p: 64, s: 3.25, l: 1.5, v: 0.35, sl: true }];
  part.notes[2] = [{ p: 71, s: 5, l: 2, v: 1 }];
  const before = store.snapshot();
  const rows = copyRows(store, [2, 1], true);
  assert.deepEqual(part.notes, {});
  assert.throws(() => pasteRows(store, [4], rows), /Select 2/);
  assert.equal(pasteRows(store, [4, 3], rows), 3);
  assert.deepEqual(part.notes[3], rows[0]);
  assert.deepEqual(part.notes[4], rows[1]);
  part.notes[3][0].p = 35;
  assert.equal(rows[0][0].p, 62);
  store.undo();
  store.undo();
  assert.equal(store.snapshot(), before);
  assert.equal(pasteRows(store, [2, 3, 4], [rows[0]]), 6);
  store.currentPattern.notes[2][1].s = 8;
  assert.equal(store.currentPattern.notes[4][1].s, 3.25);
});
