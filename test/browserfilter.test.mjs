import test from 'node:test';
import assert from 'node:assert/strict';
import { filterBrowser } from '../src/ui/browserfilter.js';

const kit = { label: 'TR-808', children: [{ label: 'Kick' }, { label: 'Snare' }] };
const catalog = [{ label: 'Drums', children: [kit, { label: 'Other', children: [{ label: 'Kick' }] }] }];

test('browser search matches across the hierarchy without mutating the original catalog', () => {
  const result = filterBrowser(catalog, '  KICK   808  ');
  assert.equal(result[0].children.length, 1);
  assert.deepEqual(result[0].children[0].children, [kit.children[0]]);
  assert.equal(kit.children.length, 2);
  assert.equal(filterBrowser(catalog, 'brass').length, 0);
});

test('a matching folder keeps its presets and an empty search reuses the catalog', () => {
  assert.equal(filterBrowser(catalog, '808')[0].children[0], kit);
  assert.equal(filterBrowser(catalog, '  '), catalog);
});

test('phrases, ordered wildcard fragments, exclusions and alternatives share path matching', () => {
  const leaves = [{ label: 'Kíck dry.wav' }, { label: 'Deep Kick wet.wav' }, { label: 'tight hat.aif' }];
  const bank = [{ label: 'Drums', children: leaves }];
  const names = (q) => filterBrowser(bank, q).flatMap((row) => row.children.map((n) => n.label));
  assert.deepEqual(names('drums AND kick NOT wet'), ['Kíck dry.wav']);
  assert.deepEqual(names('"deep kick" OR h*t.aif'), ['Deep Kick wet.wav', 'tight hat.aif']);
  assert.deepEqual(names('drums -kick'), ['tight hat.aif']);
  assert.deepEqual(names('drums -".wav"'), ['tight hat.aif']);
  assert.deepEqual(names('K*DR*wav'), ['Kíck dry.wav']);
  assert.deepEqual(names('kick OR'), ['Kíck dry.wav', 'Deep Kick wet.wav']);
  assert.deepEqual(names('(.*)+'), []);
  assert.deepEqual(names('a*'.repeat(5000)), []);
  assert.deepEqual(names('NOT drums'), []);
});

test('searchable aliases stay out of display names', () => {
  const node = { label: 'Tines', keywords: 'FM keys' };
  assert.deepEqual(filterBrowser([node], 'fm tin'), [node]);
});
