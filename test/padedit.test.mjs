import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { makePads } from '../src/audio/pads.js';
import { importPadFiles, mapPadKeys, padDestinations } from '../src/padedit.js';

const files = ['kick', 'snare', 'hat'].map((name) => ({ name, data: new ArrayBuffer(10), buffer: { duration: 1 } }));

test('rack drops fill only free slots and never partially replace a kit', () => {
  const store = new Store();
  const ch = store.addChannel({ type: 'pads' });
  ch.pads[17].layers = ch.pads[4].layers;
  assert.deepEqual(importPadFiles(store, ch, 0, files, 'empty'), [16, 18, 19]);
  assert.equal(ch.pads[17].layers[0].voice, 'snarefat');
  assert.equal(store.samples.size, 3);
  assert.equal(store.samples.get(ch.pads[19].layers[0].sampleId).name, 'hat');
  assert.throws(() => padDestinations(ch.pads, 0, 13, 'empty'), /12 empty/);
  assert.throws(() => importPadFiles(store, ch, 30, files, 'map'), /Only 2/);
  assert.equal(store.samples.size, 3);
  assert.ok(store.undo());
  assert.equal(store.samples.size, 0);
  assert.equal(store.channel(ch.id).pads[16].layers.length, 0);
  assert.ok(store.redo());
  assert.equal(store.samples.size, 3);
});

test('velocity drops, reuse, and replacement keep key assignments and pad routing', () => {
  const store = new Store();
  const ch = store.addChannel({ type: 'pads', emptyPads: true });
  Object.assign(ch.pads[3], { mixer: 11, key: 112 });
  importPadFiles(store, ch, 3, files, 'spread');
  assert.deepEqual(ch.pads[3].layers.map((l) => [l.min, l.max]), [[1, 42], [43, 85], [86, 127]]);
  const id = ch.pads[3].layers[1].sampleId;
  assert.equal(ch.rootPitch, 112);
  importPadFiles(store, ch, 3, [{ id }], 'append');
  assert.equal(ch.pads[3].layers.length, 4);
  assert.throws(() => padDestinations(ch.pads, 3, 29, 'append'), /32 layers/);
  assert.throws(() => padDestinations(ch.pads, 3, 33, 'spread'), /32 layers/);
  assert.equal(store.samples.size, 3);
  importPadFiles(store, ch, 3, [{ id }], 'map');
  assert.equal(ch.pads[3].layers.length, 1);
  assert.equal(ch.pads[3].mixer, 11);
  assert.equal(ch.pads[3].key, 112);
  assert.equal(ch.pads[3].layers[0].sampleId, id);
});

test('a missing source rolls back file additions and keeps the previous mapping', () => {
  const store = new Store();
  const ch = store.addChannel({ type: 'pads' });
  const original = store.snapshot();
  assert.throws(() => importPadFiles(store, ch, 0, [files[0], { id: 999 }], 'map'), /missing sample/);
  assert.equal(store.samples.size, 0);
  assert.equal(store.snapshot(), original);
});

test('bank learn swaps overlapping keys in order, avoiding collisions with the other bank', () => {
  const store = new Store();
  const pads = makePads();
  const keys = [37, 38, 36, 40, 39, 0, 127, 42, 52, 56, 60, 62, 63, 66, 67, 65];
  const result = mapPadKeys(store, pads, 0, keys);
  assert.deepEqual(result.slice(0, 16).map((p) => p.key), keys);
  assert.equal(new Set(result.map((p) => p.key)).size, 32);
  assert.throws(() => mapPadKeys(store, pads, 16, [37, 37]));
  assert.throws(() => mapPadKeys(store, pads, 31, [2, 3]));
  assert.throws(() => mapPadKeys(store, pads, 16, [128]));
  assert.deepEqual(pads, makePads());
});
