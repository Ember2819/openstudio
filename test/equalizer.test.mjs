import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { automationLanes, scheduleControls } from '../src/audio/automation-playback.js';
import { Store } from '../src/state.js';
import { defaultEffectParams } from '../src/audio/effects.js';
import { cutQ, upgradeEq, EQ_TYPES } from '../src/audio/equalizer.js';
import { normToValue, valueToNorm, targetRange } from '../src/automation.js';

test('the seven bands can be reconfigured independently and only continuous parameters automate', async () => {
  const app = makeApp();
  const params = { type3: 'highpass', slope3: '48 dB/oct', f3: 43, q3: 0.71, enabled2: false, g7: 4 };
  const slot = { track: 2, slot: 2 };
  await call(app, 'set_effect', { ...slot, type: 'peq', params });
  const meta = (await call(app, 'list_catalog', { kind: 'effects', query: 'peq' })).effects[0].params;
  assert.deepEqual(meta.find((m) => m.key === 'type3').options, Object.keys(EQ_TYPES));
  assert.equal(meta.find((m) => m.key === 'enabled5').type, 'boolean');
  const expected = { ...defaultEffectParams('peq'), ...params };
  assert.deepEqual(app.store.project.mixer[2].fx[2].params, expected);
  for (const key of ['type3', 'enabled3', 'slope3']) assert.equal(targetRange(app.store, { kind: 'fx', ...slot, key }), null);
  for (const key of ['f3', 'q3', 'g7', 'out']) assert.ok(targetRange(app.store, { kind: 'fx', ...slot, key }));
  for (const patch of [{ enabled3: 'no' }, { type3: 'null' }, { q3: 0 }, { slope3: '72 dB/oct' }]) {
    await callFails(app, 'set_effect', { ...slot, params: { f3: 61, ...patch } });
    assert.deepEqual(app.store.project.mixer[2].fx[2].params, expected);
  }
  const s = new Store();
  s.load(app.store.serialize());
  assert.deepEqual(s.project.mixer[2].fx[2].params, expected);
});

test('old EQ settings, MIDI links and interpolated cut automation migrate once', () => {
  const s = new Store();
  const p = s.project;
  p.mixer[1].fx[0] = { type: 'peq', on: true, params: { f2: 190, q2: 8, q3: 0.3, q7: 8, g2: 3, g6: -7 } };
  const target = { kind: 'fx', track: 1, slot: 0, key: 'q1' };
  const curve = s.addAutomation({ name: 'Resonance', target, value: 0, len: 4 });
  curve.points[1].y = 1;
  p.controllerLinks.push({ cc: 58, channel: -1, target });
  s.load(s.serialize());
  const params = s.project.mixer[1].fx[0].params;
  assert.equal(params.type1, 'highpass');
  assert.equal(params.type7, 'lowpass');
  assert.equal(params.f1, 20);
  assert.equal(params.f7, 20000);
  assert.equal(params.q1, 10 ** (0.71 / 20));
  assert.equal(params.q7, 10 ** (8 / 20));
  assert.equal(params.q2, Math.SQRT1_2);
  assert.equal(params.g2, 3);
  assert.equal(params.q3, 0.3);
  assert.equal(params.f2, 190);
  assert.equal(upgradeEq(params), false);
  const legacy = s.project.automations[0].target;
  assert.equal(legacy.scale, 'cutDb');
  assert.equal(s.project.controllerLinks[0].target.scale, 'cutDb');
  for (let i = 0; i < 128; i++) {
    const y = i / 127;
    const q = normToValue(s, legacy, y);
    assert.ok(Math.abs(20 * Math.log10(q) - 0.1 * 180 ** y) < 1e-10);
    assert.ok(Math.abs(valueToNorm(s, legacy, q) - y) < 1e-10);
  }
  const levels = s.project.automations[0].points.map((pt) => normToValue(s, legacy, pt.y));
  assert.ok(Math.abs(levels[0] - 10 ** (0.1 / 20)) < 1e-10);
  assert.ok(Math.abs(levels[1] - 10 ** (18 / 20)) < 1e-10);
  const newer = s.addAutomation({ name: 'Modern', target, value: 0.5, len: 2 });
  s.addClip({ type: 'auto', track: 0, start: 0, len: 4, autoId: curve.id });
  s.addClip({ type: 'auto', track: 1, start: 3, len: 2, autoId: newer.id });
  const lanes = automationLanes(s);
  assert.equal(lanes.controls.length, 1);
  const heard = [];
  const engine = { automateEffect(t, value, time) { heard.push([time, value]); } };
  scheduleControls(s, engine, lanes, 2, 5, 0, 0.1, true);
  assert.ok(Math.abs(heard[0][1] - 10 ** (Math.sqrt(1.8) / 20)) < 1e-8);
  assert.ok(Math.abs(heard.find(([t]) => t === 0.1)[1] - Math.sqrt(1.8)) < 1e-8);
  const upgraded = s.serialize();
  s.load(upgraded);
  assert.equal(s.serialize(), upgraded);
});

test('cut order has a constant center level at a given resonance', () => {
  for (const count of [1, 2, 3, 4]) for (const q of [0.1, 0.707, 3.25, 18]) {
    const total = Array.from({ length: count }, (_, i) => cutQ(q, i, count)).reduce((a, b) => a * b, 1);
    assert.ok(Math.abs(total - q) < 1e-8);
  }
});
