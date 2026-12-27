import assert from 'node:assert/strict';
import test from 'node:test';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { bands, bandKey, controls, compressorMakeupDb } from '../src/audio/compression.js';
import { targetRange, valueToNorm, normToValue } from '../src/automation.js';
import { defaultEffectParams } from '../src/audio/effects.js';

const pos = { track: 1, slot: 0 };

test('old mixes and automation keep shared dynamics, and independent controls start from the active sound', async () => {
  const app = makeApp(), { store } = app;
  const slot = () => store.project.mixer[1].fx[0], read = () => slot().params;
  store.project.mixer[1].fx[0] = {
    type: 'multiband', on: true,
    params: { threshold: -17, ratio: 3, attack: 0.033, release: 0.4, low: 2 },
  };
  store.project.mixer[1].fx[1] = { type: 'compressor', on: true, params: { threshold: -9 } };
  store.load(store.serialize());
  assert.equal(store.project.mixer[1].fx[1].params.knee, 6);
  assert.equal(read().threshold, -17);
  assert.equal(read().knee, 6);
  for (const band of bands) {
    assert.equal(read()[band + 'Linked'], true);
    assert.equal(read()[band + 'Mode'], 'compress');
  }
  const before = store.serialize();
  const params = { highKnee: 1, highLinked: false, ratio: 7, midLinked: false, midRelease: 0.05, lowMode: 'bypass' };
  await call(app, 'set_effect', { ...pos, params });
  const independent = store.serialize();
  assert.equal(read().highRatio, 7);
  assert.equal(read().highRelease, 0.4);
  assert.equal(read().midRelease, 0.05);
  assert.equal(read().highKnee, 1);
  assert.equal(read().midKnee, 6);
  assert.equal(read().midThreshold, -17);
  assert.equal(read().lowMode, 'bypass');
  store.undo();
  assert.equal(store.serialize(), before);
  store.redo();
  store.load(store.serialize());
  assert.equal(store.serialize(), independent);
  await call(app, 'set_effect', { ...pos, params: { highLinked: false, highMode: 'mute', ratio: 3 } });
  assert.equal(read().highRatio, 7);
  assert.equal(read().highKnee, 1);
  assert.equal(read().highMode, 'mute');
  const snapshot = store.serialize();
  for (const params of [{ lowLinked: 'true' }, { midKnee: -1 }, { lowMode: 'solo' }, { highLinked: true, knee: 31 }]) {
    await callFails(app, 'set_effect', { ...pos, params });
    assert.equal(store.serialize(), snapshot);
  }
  for (const band of bands) {
    const target = (key) => ({ kind: 'fx', ...pos, key });
    assert.equal(targetRange(store, target(band + 'Mode')), null);
    assert.equal(targetRange(store, target(band + 'Linked')), null);
    for (const m of controls) {
      const t = target(bandKey(band, m.key));
      assert.deepEqual(targetRange(store, t), targetRange(store, target(m.key)));
      assert.ok(Math.abs(m.def - normToValue(store, t, valueToNorm(store, t, m.def))) < 1e-6);
    }
  }
});

test('compressor makeup stays finite across the hard and soft knee ranges', () => {
  assert.equal(defaultEffectParams('compressor').knee, 6);
  for (const threshold of [-60, -42, -18, -6, 0]) {
    for (const ratio of [1, 1.5, 4, 8, 20]) {
      const hard = compressorMakeupDb(threshold, 0, ratio);
      assert.ok(Math.abs(hard + 0.6 * threshold * (1 - 1 / ratio)) < 1e-6);
      for (const knee of [0.01, 3, 6, 12, 24, 30]) {
        const db = compressorMakeupDb(threshold, knee, ratio);
        assert.ok(Number.isFinite(db) && db >= -1e-8 && db <= -0.6 * threshold + 1e-6);
      }
    }
  }
});
