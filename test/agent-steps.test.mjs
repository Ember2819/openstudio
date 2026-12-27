import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('step edits ramp only occupied steps and move a whole chord in one undo frame', async () => {
  const app = makeApp(), s = app.store;
  const notes = [
    { pitch: 64, start: 0, length: 0.5, pan: 0.4 },
    { pitch: 60, start: 0, length: 3 },
    { pitch: 76, start: 4, length: 0.125, fine: 10 },
    { pitch: 68, start: 8, length: 1 },
    { pitch: 52, start: 9, length: 2 },
  ];
  await call(app, 'set_notes', { channel: 'Hat', notes });
  const before = s.snapshot();
  const change = {
    channel: 'Hat', from: 0, to: 9, set: { velocity: 0.2, shift: 0.25, pitch: 'C4', modY: -0.8 },
    rampTo: { velocity: 1, pitch: 'E4', modY: 0.8 },
  };
  const result = await call(app, 'edit_steps', change);
  assert.equal(result.occupiedSteps, 3);
  assert.ok(result.changed);
  assert.equal(result.added, 0);
  const out = s.currentPattern.notes[result.channel];
  assert.deepEqual(out.map((n) => n.p), [52, 48, 50, 52, 52]);
  assert.deepEqual(out.map((n) => n.v), [0.2, 0.2, 0.6, 1, 0.78]);
  assert.deepEqual(out.map((n) => n.my), [-0.8, -0.8, undefined, 0.8, undefined]);
  assert.deepEqual(out.map((n) => n.s), [0.25, 0.25, 4.25, 8.25, 9]);
  assert.deepEqual(out.map((n) => n.l), notes.map((n) => n.length));
  assert.equal(out[0].pan, 0.4);
  assert.equal(out[2].fine, 10);
  assert.equal((await call(app, 'edit_steps', change)).changed, false);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('painting, muting and restoring steps keep velocity, microtiming and pattern length', async () => {
  const app = makeApp(), s = app.store;
  const at = { channel: 'Snare', from: 15 };
  const { channel } = await call(app, 'edit_steps', { ...at, action: 'paint', set: { velocity: 0.9, shift: 0.5 } });
  const hit = { p: 60, s: 15.5, v: 0.9, l: 0.5 };
  const notes = () => s.currentPattern.notes[channel];
  assert.equal(s.currentPattern.bars, 1);
  assert.deepEqual(notes(), [hit]);
  await call(app, 'edit_steps', { ...at, action: 'mute' });
  assert.deepEqual(notes(), [{ ...hit, m: true }]);
  await call(app, 'edit_steps', { ...at, action: 'unmute', to: 24 });
  assert.deepEqual(notes(), [hit]);
  const extended = await call(app, 'edit_steps', { ...at, action: 'paint', to: 18 });
  assert.equal(extended.added, 2);
  assert.equal(extended.bars, 2);
  assert.deepEqual(notes()[0], hit);
  assert.equal((await call(app, 'edit_steps', { ...at, action: 'erase', to: 17 })).removed, 2);
  assert.deepEqual(notes(), [{ p: 60, s: 17, v: 0.78, l: 1 }]);
});

test('edits support previews, preserve undo on errors and refuse invalid ranges', async () => {
  const app = makeApp(), s = app.store;
  const before = s.snapshot();
  const base = { channel: 'Kick', from: 3 };
  for (const bad of [
    {}, { action: 'erase', set: { pitch: 42 } }, { action: 'paint', to: 2 },
    { action: 'paint', to: 20000000 }, { set: { pitch: 'H4' } }, { set: { shift: 1 } },
    { set: { fine: 10 }, rampTo: { pan: 0.5 }, to: 5 }, { set: { pan: 0.1 }, rampTo: { pan: 1 } },
  ]) assert.ok(await callFails(app, 'edit_steps', { ...base, ...bad }));
  const edits = [
    { tool: 'set_steps', arguments: { channel: 'Kick', grid: 'x..x' } },
    { tool: 'edit_steps', arguments: { ...base, set: { shift: 0.2, fine: -12 } } },
  ];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(preview.results[1].value.occupiedSteps, 1);
  assert.equal(s.snapshot(), before);
  assert.equal(s.undoStack.length, 0);
  await call(app, 'apply_edits', { edits });
  assert.equal(s.currentPattern.notes[s.selectedChannel.id][1].s, 3.2);
  s.undo();
  assert.equal(s.snapshot(), before);
});
