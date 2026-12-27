import test from 'node:test';
import assert from 'node:assert/strict';
import { openClipDraft } from '../src/clipdraft.js';
import { makeApp } from './agent-fixture.mjs';
import { sourceRange } from '../src/audio/cliprange.js';
import { valueToNorm } from '../src/automation.js';

function clip() {
  const app = makeApp();
  const { store } = app;
  store.project.bpm = 120;
  const sampleId = store.addSample('Take', new ArrayBuffer(2), { duration: 8 });
  const c = store.addClip({ type: 'audio', sampleId, track: 0, start: 0, offset: 0.5, len: 6.5,
    pitch: 0.001, fadeOut: 1.3333333, fadeOutCurve: 'smooth', gain: 1 / 3 });
  return { app, c, store };
}

test('clip changes stay in a draft until one undoable commit and never round untouched values', async () => {
  const { app, c, store } = clip();
  const before = store.snapshot();
  const edit = await openClipDraft(app, c);
  edit.change('gain', -3.7);
  edit.change('start', 9.25);
  edit.reset();
  assert.deepEqual(edit.clip, c);
  edit.change('reverse', true);
  edit.change('track', 124);
  edit.change('fadeOutTension', -27.5);
  edit.change('fadeIn', 0.25);
  edit.change('fadeInCurve', 'equalPower');
  assert.equal(store.snapshot(), before);
  edit.apply();
  assert.equal(c.gain, 1 / 3);
  assert.equal(c.fadeOut, 1.3333333);
  assert.equal(c.fadeOutTension, -0.275);
  assert.equal(c.pitch, 0.001);
  assert.equal(c.reverse, true);
  assert.equal(c.track, 124);
  assert.equal(store.undoStack.length, 1);
  store.undo();
  assert.equal(store.snapshot(), before);
});

test('tempo, mode and position edits keep the current recording trim until explicitly reset', async () => {
  const { app, c, store } = clip();
  const target = { kind: 'tempo' };
  const a = store.addAutomation({ name: 'Tempo', target, value: valueToNorm(store, target, 60), len: 4 });
  store.addClip({ type: 'auto', track: 1, autoId: a.id, start: 4, len: 4 });
  const edit = await openClipDraft(app, c);
  const source = sourceRange(c, edit.map);
  for (const [key, value] of [['start', 24], ['mode', 'stretch'], ['bpm', 102.9], ['mode', 'resample'], ['mode', '']]) {
    edit.change(key, value);
    const span = sourceRange(edit.clip, edit.map);
    for (const name in source) assert.ok(Math.abs(source[name] - span[name]) < 1e-6);
  }
  edit.change('fit');
  const span = sourceRange(edit.clip, edit.map);
  assert.equal(span.from, 0);
  assert.equal(span.to, 8);
  assert.equal(edit.clip.start, 24);
  edit.change('len', 0.001);
  assert.equal(edit.clip.fadeOut, 0.001);
});

test('automatic fade previews follow the working position and never bake in incidental edits', async () => {
  const { app, c, store } = clip();
  store.project.playlist.autoCrossfades = true;
  store.addClip({ type: 'audio', track: 0, sampleId: c.sampleId, start: 5, len: 16 });
  const edit = await openClipDraft(app, c);
  edit.change('fadeOut', 0);
  assert.equal(edit.clip.fadeOut, 1.5);
  assert.equal(edit.raw.fadeOut, undefined);
  assert.throws(() => edit.change('fadeOut', 0.1), /manual/);
  edit.change('manualFades', true);
  assert.equal(edit.clip.fadeOut, undefined);
  edit.change('manualFades', false);
  edit.change('start', 1);
  assert.equal(edit.clip.fadeOut, 2.5);
  edit.apply();
  assert.equal(c.fadeOut, undefined);
  assert.equal(c.start, 1);
});

test('invalid fields and competing project edits cannot corrupt or apply a stale draft', async () => {
  const { app, c, store } = clip();
  const edit = await openClipDraft(app, c);
  for (const [key, value] of [['start', -1], ['track', 500], ['track', 2.4], ['gain', NaN], ['len', 0], ['offset', 1e18], ['fadeIn', 100], ['pitch', -25], ['mode', 'typo']]) {
    assert.throws(() => edit.change(key, value));
    assert.deepEqual(edit.clip, c);
  }
  edit.change('gain', -96);
  assert.equal(edit.clip.gain, 0);
  c.gain = 1.5;
  assert.throws(() => edit.apply(), /Project changed/);
  assert.equal(c.gain, 1.5);
  assert.equal(store.undoStack.length, 0);
});
