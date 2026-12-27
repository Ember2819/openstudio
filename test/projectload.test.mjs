import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { ENGINE_PRESETS } from '../src/audio/instruments.js';
import { EFFECT_DEFS, defaultEffectParams } from '../src/audio/effects.js';
import { makeApp, call } from './agent-fixture.mjs';

test('invalid mixer graphs never reach a live project listener or replace an unsaved session', () => {
  const s = new Store();
  const session = s.session;
  s.addPattern('Keep me');
  let changes = 0;
  s.on('project', () => changes++);
  for (const invalid of [
    [{ sends: { 1: 1 } }],
    [null, { sends: { 501: 1 } }],
    [null, { sends: { 2: 0.8 } }, { sends: { 1: 0.8 } }],
    [null, { sends: { 2: 'bad' } }],
    [null, { fx: [{ type: 'missing-effect' }] }],
  ]) {
    assert.throws(() => s.load(JSON.stringify({ channels: [], patterns: [], mixer: invalid })), /send|feedback|effect/i);
    assert.equal(s.session, session);
    assert.equal(s.dirty, true);
    assert.equal(s.currentPattern.name, 'Keep me');
    assert.equal(changes, 0);
  }
});

test('legacy projects fill missing ids before adding a default pattern, including group and sample ids', () => {
  const s = new Store();
  s.load(JSON.stringify({
    channels: [{ id: 1, type: 'sf' }, { type: 'synth' }], patterns: [], nextId: 'NaN',
    samples: { 11: { name: 'Kick', data: 'AA==' } }, markers: [{ step: 8 }],
    playlist: { clips: [{ type: 'audio', sampleId: 11, track: 0, start: 0, len: 4, group: 'g99' }] },
  }));
  const p = s.project;
  const made = [p.channels[1].id, p.patterns[0].id, p.markers[0].id, p.playlist.clips[0].id, s.uid()];
  assert.ok(made.every((id) => Number.isSafeInteger(id) && id > 99));
  assert.equal(new Set(made).size, made.length);
  assert.equal(p.selected.pattern, p.patterns[0].id);
});

test('ambiguous references and corrupted sample metadata reject the import without changing history', () => {
  const s = new Store();
  const raw = JSON.parse(s.serialize());
  for (const problem of [
    { channels: [raw.channels[0], raw.channels[0]] },
    { channels: [{ id: 4, type: 'unknown-instrument' }] },
    { patterns: [{ id: 2 }, { id: 2 }] },
    { samples: { bogus: { name: 'Bad', data: 'AA==' } } },
    { samples: { 9: { name: 'Bad', data: null } } },
    { patterns: [{ id: 9, notes: { 1: [{ s: -0.1, l: 1, p: 60, v: 0.8 }] } }] },
  ]) {
    const before = s.project;
    assert.throws(() => s.load(JSON.stringify({ ...raw, ...problem })));
    assert.equal(s.project, before);
  }
});

test('ill-typed optional fields, missing FX parameters and stale controller links are repaired on load', async () => {
  const app = makeApp();
  const s = app.store;
  s.load(JSON.stringify({
    name: {}, mode: 'weird', loop: { start: 2, end: 1 }, masterPitch: 'zero', swing: -1,
    channels: [{ id: 1, type: 'synth', name: null, mixer: 2.5, pan: -80, params: { cutoff: 'loud', wave1: 'x' } }],
    patterns: [{ id: 2, notes: { 1: [{ p: 60, s: 1, l: 1 }] } }],
    mixer: [null, { name: [], vol: -0.2, fx: [{ type: 'delay' }] }],
    playlist: { tracks: [{ mixer: 900, name: 3 }] },
    controllerLinks: [{ cc: 7, channel: -1, target: { kind: 'channel', id: 3, param: 'pan' } }],
    selected: { mixer: 1.4 },
  }));
  const p = s.project;
  assert.equal(p.name, 'Untitled');
  assert.equal(p.mode, 'pattern');
  assert.equal(p.loop, null);
  assert.equal(p.masterPitch + p.swing, 0);
  assert.equal(p.channels[0].mixer, 0);
  assert.equal(typeof p.channels[0].name, 'string');
  assert.equal(typeof p.channels[0].params.cutoff, 'number');
  assert.equal(p.channels[0].params.wave1, 'sawtooth');
  assert.equal(p.channels[0].pan, -1);
  assert.equal(p.patterns[0].notes[1][0].v, 0.78);
  assert.equal(p.mixer[1].vol, 0);
  assert.equal(p.mixer[1].fx[0].on, true);
  assert.deepEqual(p.mixer[1].fx[0].params, defaultEffectParams('delay'));
  assert.equal(p.selected.mixer, 0);
  assert.equal(p.playlist.tracks[0].mixer, 0);
  assert.equal(p.controllerLinks.length, 0);
  assert.ok((await call(app, 'get_project')).mixer.length);
  const reopened = new Store();
  reopened.load(s.serialize());
  assert.deepEqual(reopened.project, s.project);
});

test('normalization sorts automation without swapping stacked keyframes, and repairs clip offsets', () => {
  const s = new Store();
  s.load(JSON.stringify({
    channels: [], patterns: [],
    automations: [{ id: 12, target: { kind: 'tempo' }, points: [{ x: 8, y: 5 }, { x: 0, y: -1 }, { x: 8, y: 0.25 }] }],
    playlist: { clips: [{ id: 14, type: 'auto', autoId: 12, start: 0, len: 8, track: 0, offset: 'four' }] },
  }));
  const a = s.automation(12);
  assert.deepEqual(a.points, [{ x: 0, y: 0 }, { x: 8, y: 1 }, { x: 8, y: 0.25 }]);
  assert.equal(a.len, 8);
  assert.equal(s.project.playlist.clips[0].offset, 0);
});

test('the demo, all generator presets and every built-in effect round-trip without a setting change', () => {
  const app = makeApp();
  app.actions.loadDemo();
  const s = app.store;
  const reopened = new Store();
  reopened.load(s.serialize());
  assert.deepEqual(reopened.project, s.project);
  for (const [type, groups] of Object.entries(ENGINE_PRESETS)) {
    for (const { name, params } of Object.values(groups).flat()) s._addChannel({ type, name, preset: params });
  }
  Object.keys(EFFECT_DEFS).forEach((type, i) => {
    s.project.mixer[i].fx[0] = { type, params: defaultEffectParams(type), on: true };
  });
  reopened.load(s.serialize());
  assert.deepEqual(reopened.project, s.project);
});
