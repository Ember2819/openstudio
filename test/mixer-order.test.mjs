import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { mixerMove, moveInserts, stripId, stripIndex } from '../src/mixerorder.js';
import { link } from '../src/controllers.js';

test('every valid mixer relocation is a stable permutation, including discontinuous selections', () => {
  const { store: s } = makeApp();
  for (const tracks of [[1], [2, 3, 8], [4, 98, 121], [125], [63, 64]]) {
    for (let shift = 1 - tracks[0]; shift <= 125 - tracks.at(-1); shift++) {
      const dest = mixerMove(s.project.mixer, tracks, shift);
      assert.equal(dest[0], 0);
      assert.equal(new Set(dest).size, 126);
      let last = -1;
      dest.forEach((j, i) => {
        if (tracks.includes(i)) assert.equal(j, i + shift);
        else { assert.ok(last < j && j < 126); last = j; }
      });
    }
  }
  for (const tracks of [[0], [2, 2], [-1], [], [125]]) assert.throws(() => moveInserts(s, tracks, 1), RangeError);
  assert.equal(s.dirty, false);
});

test('moving a bus and source remaps all inputs, automation, disconnected Auto Mix records and MIDI once', async () => {
  const app = makeApp(), s = app.store, p = s.project;
  const pads = s._addChannel({ type: 'pads', name: 'Kit', mixer: 1 });
  pads.pads[0].mixer = 2;
  pads.pads[1].mixer = 0;
  p.selected.mixer = 1;
  p.playlist.tracks[2].mixer = 3;
  Object.assign(p.mixer[1], { name: 'Drums', master: false, sends: { 3: 0.45 }, autoMix: { sends: { 3: 0.45, 4: 0.55 } } });
  await call(app, 'set_effect', { track: 3, slot: 4, type: 'vocoder', params: { source: 2 } });
  await call(app, 'set_effect', { track: 4, slot: 0, type: 'sidechain', params: { source: 3 } });
  const targets = [{ kind: 'send', track: 1, to: 3 }, { kind: 'fx', track: 3, slot: 4, key: 'gain' },
    { kind: 'slotMix', track: 4, slot: 0 }, { kind: 'mixer', track: 2, param: 'vol' }];
  targets.forEach((target, cc) => {
    const a = s.addAutomation({ name: 'A' + cc, target, value: 0.8 });
    link(s, cc, -1, target).target = a.target;
  });
  const before = s.snapshot();
  const dest = moveInserts(s, [1, 3], 2);
  assert.deepEqual(dest.slice(0, 6), [0, 3, 1, 5, 2, 4]);
  assert.equal(p.selected.mixer, 3);
  assert.equal(p.mixer[3].name, 'Drums');
  assert.equal(p.mixer[1].name, 'Insert 1');
  assert.equal(p.mixer[3].master, false);
  assert.deepEqual(p.mixer[3].sends, { 5: 0.45 });
  assert.deepEqual(p.mixer[3].autoMix.sends, { 5: 0.45, 2: 0.55 });
  assert.equal(p.mixer[5].fx[4].params.source, 1);
  assert.equal(p.mixer[2].fx[0].params.source, 5);
  assert.equal(pads.mixer, 3);
  assert.equal(pads.pads[0].mixer, 1);
  assert.equal(pads.pads[1].mixer, 0);
  assert.equal(p.playlist.tracks[2].mixer, 5);
  for (const list of [p.automations, p.controllerLinks]) {
    assert.deepEqual(list.map((a) => a.target.track), [3, 5, 2, 1]);
    assert.equal(list[0].target.to, 5);
  }
  const after = s.snapshot();
  s.undo();
  assert.equal(s.snapshot(), before);
  s.redo();
  assert.equal(s.snapshot(), after);
  s.load(s.serialize());
  assert.equal(stripIndex(s.project, 1), 3);
  assert.equal(stripId(s.project, 2), 4);
  moveInserts(s, [3, 5], -2);
  assert.equal(s.project.mixerOrder, undefined);
  assert.deepEqual(s.project.mixer[1].sends, { 3: 0.45 });
});

test('a mixer batch previews routing changes and composes later edits using new track numbers', async () => {
  const app = makeApp(), s = app.store;
  const before = s.snapshot();
  const edits = [
    { tool: 'move_mixer_track', as: 'kick', arguments: { from: 1, to: 5 } },
    { tool: 'route_mixer_tracks', arguments: { action: 'only', from: [{ $ref: 'kick.track' }, 1], to: 6 } },
    { tool: 'route_mixer_tracks', arguments: { action: 'sidechain', from: [3, 4], to: 6 } },
  ];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(preview.results[0].value.moved.length, 5);
  assert.deepEqual(preview.results[2].value.slots, [0, 1]);
  assert.equal(s.snapshot(), before);
  await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.equal(s.channel(1).mixer, 5);
  for (const i of [5, 1]) {
    assert.equal(s.project.mixer[i].master, false);
    assert.deepEqual(s.project.mixer[i].sends, { 6: 0.8 });
  }
  assert.deepEqual(s.project.mixer[6].fx.slice(0, 2).map((fx) => fx.params.source), [3, 4]);
  assert.match(await callFails(app, 'move_mixer_track', { from: 1, to: 2, expectedRevision: preview.revision }), /changed/);
  assert.equal(s.undoStack.length, 1);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('route only preserves destination level and controls, rejecting feedback via a key even in a group', async () => {
  const app = makeApp(), s = app.store;
  for (const to of [2, 3]) {
    await call(app, 'set_send', { from: 1, to, level: 0 });
    const target = { kind: 'send', track: 1, to };
    await call(app, 'create_automation', { target });
    link(s, to, -1, target);
  }
  const route = (from, to, action) => call(app, 'route_mixer_tracks', { from, to, action });
  const result = await route([1], 2, 'only');
  assert.deepEqual(result.removed, [{ from: 1, to: 3 }]);
  assert.deepEqual(s.project.mixer[1].sends, { 2: 0 });
  assert.equal(s.project.automations.length, 1);
  assert.equal(s.project.controllerLinks[0].cc, 2);
  await route([2], 3, 'sidechain');
  await route([2], 3, 'sidechain');
  assert.equal(s.project.mixer[3].fx.filter(Boolean).length, 1);
  const before = s.snapshot();
  for (const action of ['add', 'only', 'sidechain'])
    assert.match(await callFails(app, 'route_mixer_tracks', { from: [4, 3], to: 1, action }), /feedback/);
  assert.match(await callFails(app, 'set_send', { from: 3, to: 1, level: 0.2 }), /feedback/);
  assert.match(await callFails(app, 'set_effect', { track: 1, type: 'sidechain', params: { source: 3 } }), /feedback/);
  assert.equal(s.snapshot(), before);
  await route([1], 0, 'only');
  assert.equal(s.project.mixer[1].master, undefined);
  assert.deepEqual(s.project.mixer[1].sends, {});
  assert.equal(s.project.automations.length + s.project.controllerLinks.length, 0);
});

test('old projects with orphan curves or broken strip identities can still be inspected', async () => {
  const app = makeApp(), s = app.store;
  const p = s.project;
  p.mixerOrder = p.mixer.map(() => 1);
  s.addAutomation({ name: 'Missing', target: { kind: 'mixer', track: 999, param: 'vol' }, value: 0.5 });
  s.load(s.serialize());
  assert.equal(s.project.mixerOrder, undefined);
  const summary = await call(app, 'get_project');
  assert.equal(summary.mixer.length, 5);
  assert.equal(summary.automations.length, 1);
});
