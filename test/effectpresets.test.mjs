import assert from 'node:assert/strict';
import test from 'node:test';
import { EffectPresets, effectPresetsFor, effectSettings, compareEffect } from '../src/effectpresets.js';
import { EFFECT_DEFS, defaultEffectParams } from '../src/audio/effects.js';
import { call, callFails, makeApp } from './agent-fixture.mjs';

function library(storage = new Map()) {
  return new EffectPresets(() => ({
    getItem: (k) => storage.get(k) ?? null, setItem: (k, value) => storage.set(k, value),
  }));
}
const pos = { track: 2, slot: 1 };

test('every effect has complete, unique patches with no routing or unrecognized parameters', () => {
  const entries = effectPresetsFor({});
  const keys = new Set();
  for (const type of Object.keys(EFFECT_DEFS)) {
    const list = effectPresetsFor({}, type);
    assert.ok(list.length >= 2, type);
    const params = effectSettings({ type, params: defaultEffectParams(type) });
    const heard = new Set([JSON.stringify(params)]);
    for (const p of list) {
      assert.deepEqual(Object.keys(p.params), Object.keys(params));
      assert.equal(p.params.source, undefined);
      assert.ok(Object.isFrozen(p.params));
      assert.ok(!heard.has(JSON.stringify(p.params)), p.name);
      heard.add(JSON.stringify(p.params));
      keys.add(p.type + '/' + p.name.toLowerCase());
    }
  }
  assert.equal(keys.size, entries.length);
});

test('A/B compares only sound settings, preserves bindings and travels through undo, slot moves and reload', async () => {
  const app = makeApp(), s = app.store;
  const get = (k = 1) => s.project.mixer[2].fx[k];
  await call(app, 'set_effect', { ...pos, type: 'sidechain', params: { source: 4, depth: 11 }, on: false, wet: 0.7 });
  const target = { ...pos, kind: 'fx', key: 'depth' };
  s.addAutomation({ name: 'Depth', target, value: 0.6, len: 16 });
  s.project.controllerLinks.push({ channel: -1, cc: 12, target });
  const before = s.undoStack.length;
  const selection = { ...pos, compare: 'B', preset: 'light ducking', params: { release: 0.24 } };
  const { effects: [row] } = await call(app, 'set_effect', selection);
  assert.equal(s.undoStack.length, before + 1);
  assert.equal(row.comparison.active, 'B');
  assert.equal(row.comparison.changes.depth, 11);
  assert.equal(row.params.depth, 5);
  assert.equal(row.params.release, 0.24);
  assert.equal(get().compare.other.source, undefined);
  assert.equal(get().params.source, 4);
  assert.equal(row.on, false);
  assert.equal(row.wet, 0.7);
  s.undo();
  assert.equal(get().compare, undefined);
  assert.equal(get().params.depth, 11);
  s.redo();
  assert.equal(get().params.depth, 5);
  await call(app, 'set_effect', { ...pos, params: { source: 6 } });
  await call(app, 'set_effect', { ...pos, compare: 'A' });
  assert.equal(get().params.depth, 11);
  assert.equal(get().params.source, 6);
  await call(app, 'move_effect', { ...pos, direction: 'down' });
  const once = s.serialize();
  s.load(once);
  assert.equal(s.serialize(), once);
  assert.equal(s.project.automations[0].target.slot, 2);
  assert.equal(s.project.controllerLinks[0].target.slot, 2);
  await call(app, 'set_effect', { ...pos, slot: 2, compare: 'B' });
  assert.equal(get(2).params.depth, 5);
  assert.equal(get(2).params.source, 6);
  await call(app, 'set_effect', { ...pos, slot: 2, compare: 'copy' });
  assert.deepEqual(get(2).compare.other, effectSettings(get(2)));
  await call(app, 'set_effect', { ...pos, slot: 2, compare: 'A' });
  assert.equal(get(2).params.depth, 5);
});

test('saved effect presets work in dry runs and atomic batches without replaying a key input or slot blend', async () => {
  const app = makeApp(), s = app.store, storage = new Map();
  app.effectPresets = library(storage);
  await call(app, 'set_effect', { ...pos, type: 'vocoder', params: { source: 4, sibilance: 0.85 }, wet: 0.35 });
  const snapshot = s.serialize();
  const save = { ...pos, name: 'Wide voice' };
  await callFails(app, 'save_effect_preset', { ...save, expectedRevision: 'stale' });
  const result = await call(app, 'save_effect_preset', save);
  assert.equal(result.params.source, undefined);
  assert.equal(result.params.sibilance, 0.85);
  await callFails(app, 'save_effect_preset', { ...pos, name: 'Wide Voice' });
  await callFails(app, 'save_effect_preset', { ...pos, name: 'Clear speech' });
  app.effectPresets = library(storage);
  const hits = await call(app, 'list_catalog', { kind: 'effect_presets', effect: 'vocoder', source: 'saved', query: 'wid' });
  assert.equal(hits.total, 1);
  assert.equal(hits.presets[0].name, 'Wide voice');
  const destination = { track: 5, slot: 0 };
  const edits = [
    { tool: 'set_effect', arguments: { ...destination, type: 'vocoder', params: { source: 1 } } },
    { tool: 'set_effect', arguments: { ...destination, preset: 'wide VOICE' } },
  ];
  const dry = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.ok(dry.changed && !dry.applied);
  assert.equal(s.serialize(), snapshot);
  await call(app, 'apply_edits', { edits });
  const [fx] = (await call(app, 'get_mixer_track', { track: 5 })).effects;
  assert.equal(fx.params.source, 1);
  assert.equal(fx.params.sibilance, 0.85);
  assert.equal(fx.wet, 1);
  s.undo();
  assert.equal(s.serialize(), snapshot);
  assert.ok(app.effectPresets.find('vocoder', save.name));
});

test('failed comparisons and stale edits never change the live bank, and untrusted saved settings stay bounded', async () => {
  const app = makeApp(), s = app.store;
  await call(app, 'set_effect', { ...pos, type: 'peq', preset: 'Telephone' });
  const before = s.serialize();
  for (const args of [
    { compare: 'B', params: { q7: 99 } }, { preset: 'Slapback' }, { type: null, compare: 'A' },
    { compare: 'B', expectedRevision: 'old' }, { compare: 'copy', params: { f2: 125 } },
  ]) {
    await callFails(app, 'set_effect', { ...pos, ...args });
    assert.equal(s.serialize(), before);
  }
  const first = s.project.mixer[2].fx[1];
  first.compare = { active: 'B', other: { source: 2, q3: 15000, enabled6: 'ok', extra: 'ignore' } };
  s.load(s.serialize());
  const loaded = s.project.mixer[2].fx[1];
  compareEffect(loaded, 'A');
  assert.equal(loaded.params.source, undefined);
  assert.equal(loaded.params.extra, undefined);
  assert.equal(loaded.params.q3, 18);
  assert.equal(loaded.params.enabled6, true);
});
