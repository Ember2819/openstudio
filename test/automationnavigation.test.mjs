import test from 'node:test';
import assert from 'node:assert/strict';
import { sourcePlacement, visibleWindow, zoomWindow } from '../src/ui/automationnavigation.js';
import { MAX_STEP } from '../src/timeline.js';

test('a seek in an automation source prefers the nearest audible trimmed copy', () => {
  const clip = { type: 'auto', track: 0, start: 8, offset: 2, len: 6, autoId: 1 };
  const project = { playlist: {
    clips: [clip, { ...clip, start: 46, offset: 4 }, { ...clip, start: 30, track: 1 }, { ...clip, start: 29, mute: true }, { ...clip, start: 32, autoId: 2 }],
    tracks: [{}, { mute: true }, { solo: true }],
  } };
  assert.equal(sourcePlacement(project, 1, 2, 32), 8);
  assert.equal(sourcePlacement(project, 1, 4.5, 32), 46.5);
  assert.equal(sourcePlacement(project, 1, 4.5, 10), 10.5);
  assert.equal(sourcePlacement(project, 1, 10, 10), 52);
  assert.equal(sourcePlacement(project, 1, 1, 2), null);
  assert.equal(sourcePlacement(project, 1, 11, 12), null);
});

test('zoom centers on the cursor and panning stays in the automation source', () => {
  const view = zoomWindow(32, null, 2, 24);
  assert.deepEqual(view, { start: 12, end: 28 });
  assert.deepEqual(visibleWindow(32, 31, 16), { start: 16, end: 32 });
  assert.deepEqual(visibleWindow(32, -2, 16), { start: 0, end: 16 });
  assert.equal(zoomWindow(32, view, 0, 12), null);
  assert.equal(zoomWindow(32, view, 0.5, 14), null);
  assert.equal(zoomWindow(0.033, null, 2, 0), null);
  assert.deepEqual(zoomWindow(MAX_STEP, null, 2 ** 40, MAX_STEP), { start: MAX_STEP - 1 / 16, end: MAX_STEP });
});
