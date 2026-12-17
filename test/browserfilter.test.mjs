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
