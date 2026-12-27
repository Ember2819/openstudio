import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { EFFECT_DEFS } from '../src/audio/effects.js';
import { PARAM_META } from '../src/audio/instruments.js';
import { parameterUnits, automationUnits } from '../src/ui/parameterunits.js';

test('control entry distinguishes stored milliseconds from seconds and scales faders to unity', () => {
  const store = new Store();
  const fx = (type, key) => {
    store.project.mixer[0].fx[0] = { type };
    return automationUnits(store, { kind: 'fx', track: 0, slot: 0, key });
  };
  assert.deepEqual(fx('reverb', 'pre'), { suffix: 'ms', factor: 1000 });
  assert.deepEqual(fx('delay', 'time'), { suffix: 'ms', factor: 1 });
  assert.deepEqual(fx('delay', 'mix'), { suffix: '%', factor: 100 });
  assert.deepEqual(fx('reverb', 'size'), { suffix: 's', factor: 1 });
  assert.deepEqual(automationUnits(store, { kind: 'tempo' }), { suffix: 'BPM', factor: 1 });
  assert.equal(automationUnits(store, { kind: 'channel', param: 'vol' }).factor * 0.78, 100);
  assert.equal(automationUnits(store, { kind: 'mixer', param: 'vol' }).factor * 0.8, 100);
  assert.equal(automationUnits(store, { kind: 'channel', param: 'pan' }).factor * -0.5, -50);
});

test('all numeric instrument and effect fields expose finite display scales matching their formatter', () => {
  const all = [...Object.values(PARAM_META), ...Object.values(EFFECT_DEFS).map((fx) => fx.params)].flat();
  for (const param of all) {
    if (param.type || param.min == null) continue;
    const { suffix, factor } = parameterUnits(param);
    assert.ok(factor > 0 && Number.isFinite(factor));
    if (!['ms', '%'].includes(suffix)) continue;
    const shown = param.fmt(param.max);
    assert.ok(Math.abs(parseFloat(shown) - factor * param.max) < 0.501, param.key + ' ' + shown);
  }
});
