import assert from 'node:assert/strict';
import test from 'node:test';
import { InstrumentPresets, matchingPreset, presetsFor } from '../src/presets.js';
import { defaultParams, PARAM_META } from '../src/audio/instruments.js';
import { call, callFails, makeApp } from './agent-fixture.mjs';

function storage() {
  let contents = null;
  return {
    getItem: () => contents,
    setItem: (_, value) => { contents = value; },
  };
}

test('factory recognition includes defaults and each published control', () => {
  const factory = presetsFor({});
  assert.ok(factory.length >= 104);
  for (const p of factory) {
    assert.deepEqual(Object.keys(p.params).sort(), PARAM_META[p.type].map((m) => m.key).sort(), p.name);
    assert.equal(matchingPreset(p, factory), p);
    for (const m of PARAM_META[p.type]) {
      const ch = { ...p, params: { ...p.params, [m.key]: null } };
      assert.equal(matchingPreset(ch, [p]), undefined);
    }
  }
});

test('local programs are immutable and replacing one is explicit and scoped to its generator', () => {
  const saved = storage();
  const lib = new InstrumentPresets(() => saved);
  let changes = 0;
  lib.on('change', () => changes++);
  const ch = { type: 'fm', params: { ...defaultParams('fm'), cutoff: 550 } };
  const first = lib.save(ch, '  Matinée  ');
  ch.params.cutoff = 600;
  assert.equal(first.params.cutoff, 550);
  assert.throws(() => { first.params.cutoff = 30; }, TypeError);
  assert.throws(() => lib.save(ch, 'MATINE\u0301E'), /saved preset/);
  assert.throws(() => lib.save(ch, 'FM E-Piano'), /factory/);
  assert.throws(() => lib.save(ch, 'Other', first), /changed/);
  assert.throws(() => lib.save({ type: 'sampler', params: {} }, 'Sample'), /generator/);
  const second = lib.save(ch, 'Matinée', first);
  assert.equal(second.params.cutoff, 600);
  assert.throws(() => lib.remove(first), /existing/);
  lib.save({ type: 'organ', params: {} }, first.name);
  assert.equal(changes, 3);
  const reopen = new InstrumentPresets(() => saved);
  assert.deepEqual(reopen.find('fm', 'matinée'), second);
  reopen.remove(reopen.find('fm', 'matinée'));
  assert.ok(reopen.find('organ', 'matinée'));
  assert.equal(new InstrumentPresets(() => saved).find('fm', first.name), undefined);
});

test('invalid patches, stale changes and storage failures leave existing sounds alone', () => {
  const saved = storage();
  const one = new InstrumentPresets(() => saved);
  const two = new InstrumentPresets(() => saved);
  const ch = { type: 'synth', params: defaultParams('synth') };
  one.save(ch, 'Deep');
  assert.throws(() => two.save(ch, 'Other'), /another window/);
  assert.equal(two.find('synth', 'deep').name, 'Deep');
  for (const name of ['/', 'bad\\patch', '\n', 'x'.repeat(81)]) assert.throws(() => one.save(ch, name));
  for (const [k, v] of [['wave1', 'invalid'], ['mix', NaN], ['release', -5], ['mono', 'no']]) {
    assert.throws(() => one.save({ ...ch, params: { [k]: v } }, 'Test'), /Invalid/);
  }
  const previous = one.entries;
  saved.setItem(null, '{');
  one.reload();
  assert.equal(one.entries, previous);
  assert.throws(() => one.save(ch, 'New'), /Cannot read/);
  assert.equal(saved.getItem(), '{');
  const fail = new InstrumentPresets(() => ({ getItem: () => null, setItem: () => { throw new Error('Disk full'); } }));
  assert.throws(() => fail.save(ch, 'New'), /Disk full/);
  assert.ok(!fail.find('synth', 'New'));
});

test('MCP can save, discover and reload a custom sound in an atomic arrangement', async () => {
  const app = makeApp();
  const saved = storage();
  app.presets = new InstrumentPresets(() => saved);
  const ch = await call(app, 'add_channel', { type: 'synth', preset: 'Saw Lead', params: { cutoff: 875 } });
  assert.equal(ch.preset, undefined);
  const { revision } = await call(app, 'get_project');
  const undo = app.store.undoStack.length;
  const args = { channel: ch.id, name: 'Low lead', expectedRevision: revision };
  const p = await call(app, 'save_preset', args);
  assert.equal(p.params.cutoff, 875);
  assert.equal(app.store.undoStack.length, undo);
  assert.match(await callFails(app, 'save_preset', args), /saved preset/);
  assert.match(await callFails(app, 'save_preset', { ...args, expectedRevision: 'old' }), /revision mismatch/);
  const found = await call(app, 'list_catalog', { kind: 'synth_presets', source: 'saved', query: 'lead' });
  assert.equal(found.presets.length, 1);
  assert.equal(found.presets[0].name, p.name);
  const factory = await call(app, 'list_catalog', { kind: 'synth_presets', source: 'factory' });
  assert.ok(!factory.presets.some((item) => item.name === p.name));
  const edits = [
    { tool: 'add_channel', arguments: { type: 'synth', preset: p.name } },
    { tool: 'update_channel', arguments: { channel: ch.id, preset: p.name, name: 'Line' } },
  ];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(preview.results[0].value.preset, p.name);
  await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.equal(app.store.channel(ch.id).name, 'Line');
  assert.equal(app.store.selectedChannel.params.cutoff, 875);
  app.presets.remove(app.presets.find('synth', p.name));
  assert.equal(app.store.selectedChannel.params.cutoff, 875);
  assert.equal(app.store.undoStack.length, undo + 1);
  assert.match(await callFails(app, 'add_channel', { type: 'synth', preset: p.name }), /No synth preset/);
});
