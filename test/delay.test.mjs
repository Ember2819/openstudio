import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { ECHO_STEPS, delayMs } from '../src/audio/delay.js';
import { defaultEffectParams } from '../src/audio/effects.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('old delays keep the original stereo signal and new mono selections round-trip', () => {
  const store = new Store();
  const effects = store.project.mixer[1].fx;
  effects[0] = { type: 'delay', params: { mode: 'mono', time: 460 }, on: true };
  effects[1] = { type: 'delay', params: { mode: 'ping-pong' }, on: false };
  effects[2] = { type: 'delay', params: { ...defaultEffectParams('delay'), mode: 'mono' }, on: true };
  store.load(store.serialize());
  const [s, p, m] = store.project.mixer[1].fx;
  assert.equal(s.params.mode, 'stereo');
  assert.equal(s.params.sync, 'free');
  assert.equal(delayMs(s.params, 120), 460);
  assert.equal(p.params.mode, 'ping-pong');
  assert.equal(p.on, false);
  assert.equal(m.params.mode, 'mono');
  const saved = store.serialize();
  store.load(saved);
  assert.equal(store.serialize(), saved);
});

test('sync offers note divisions and reports the actual project setting in milliseconds', async () => {
  const app = makeApp();
  const slot = { track: 1, slot: 0 };
  app.store.project.bpm = 150;
  let fx = (await call(app, 'set_effect', { ...slot, type: 'delay', params: { sync: '1/8 dotted', time: 345 } })).effects[0];
  assert.equal(fx.delayMsAtProjectTempo, 300);
  assert.equal(fx.params.time, 345);
  app.store.project.bpm = 120;
  fx = (await call(app, 'get_mixer_track', { track: 1 })).effects[0];
  assert.equal(fx.delayMsAtProjectTempo, 375);
  const catalog = (await call(app, 'list_catalog', { kind: 'effects', query: 'delay' })).effects[0];
  assert.deepEqual(catalog.params.find((m) => m.key === 'sync').options, ['free', ...Object.keys(ECHO_STEPS)]);
  await callFails(app, 'set_effect', { ...slot, params: { sync: '1/17' } });
  fx = (await call(app, 'set_effect', { ...slot, params: { sync: '1/4 triplet' } })).effects[0];
  assert.equal(fx.delayMsAtProjectTempo, 333.333);
  fx = (await call(app, 'set_effect', { ...slot, params: { sync: 'free' } })).effects[0];
  assert.equal(fx.delayMsAtProjectTempo, 345);
  assert.equal(delayMs({ sync: '1/1' }, 10), 24000);
  assert.equal(delayMs({ sync: '1/8' }, 120), 250);
});
