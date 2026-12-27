import test from 'node:test';
import assert from 'node:assert/strict';
import { atZone, dragZone, keyInput, splitVelocity } from '../src/zoneedit.js';
import { pickZones, validZones } from '../src/audio/zones.js';

const a = { root: 60, lo: 48, hi: 72, sampleId: 1 };
const b = { ...a, sampleId: 2 };
const c = { root: 90, lo: 83, hi: 92, sampleId: 3 };

test('key fields accept studio pitches and exact MIDI numbers, including the last octave', () => {
  assert.deepEqual([' C5', 'Db2', 'G10', 'C0', '0', '127', '', 'B10', 'F5.2', '128'].map(keyInput),
    [60, 25, 127, 0, 0, 127, null, null, null, null]);
});

test('map hit tests see soft, hard and completely overlapping layers', () => {
  const stacked = [{ ...a, vhi: 0.4 }, { ...b, vlo: 0.7 }, { ...b, vlo: 0.8 }];
  assert.equal(atZone(stacked, 48, 0), 0);
  assert.equal(atZone(stacked, 72, 127), 2);
  assert.equal(atZone(stacked, 72, 127, 2, true), 1);
  assert.equal(atZone(stacked, 72, 127, 1), 1);
  assert.equal(atZone(stacked, 72, 70), -1);
  assert.equal(atZone(stacked, 30, 127), -1);
});

test('dragging one edge keeps the opposite boundary and fractional layer limits', () => {
  const z = { ...a, vlo: 0.25, vhi: 0.75 };
  assert.deepEqual(dragZone(z, 'nw', 100, 200), { ...z, lo: 72, vhi: 1 });
  assert.deepEqual(dragZone(z, 'se', -80, -100), { ...z, hi: 48, vlo: 0 });
  assert.deepEqual(dragZone(z, 'w', -90, 40), { ...z, lo: 0 });
  assert.deepEqual(dragZone(z, 'move', -100, 120), { ...z, lo: 0, hi: 24, vlo: 0.5, vhi: 1 });
  assert.deepEqual(dragZone(z, 'move', 100, -120), { ...z, lo: 103, hi: 127, vlo: 0, vhi: 0.5 });
  for (const handle of ['move', 'n', 's', 'ne', 'sw', 'nw', 'se']) {
    assert.deepEqual(dragZone(z, handle, 0, 0), z);
    assert.ok(validZones([dragZone(z, handle, -999, 999), dragZone(z, handle, 999, -999)]));
  }
});

test('a velocity split only changes the chosen stack and every MIDI velocity plays one layer', () => {
  for (const n of [2, 3, 7, 21, 64, 128]) {
    const zones = splitVelocity([a, c, ...Array(n - 1).fill(b)], 0);
    assert.equal(zones[1], c);
    assert.ok(validZones(zones));
    for (let v = 0; v <= 127; v++) {
      const matched = zones.filter((z) => z !== c && z.vlo <= v / 127 && z.vhi >= v / 127);
      assert.equal(matched.length, 1);
      assert.deepEqual(pickZones(zones, 60, v / 127), matched);
    }
  }
});
