import test from 'node:test';
import assert from 'node:assert/strict';
import { appendZones, zoneReader } from '../src/audio/zones.js';
import { sampleMapping } from '../src/audio/zonemetadata.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';

function riff(...chunks) {
  const data = new ArrayBuffer(12 + chunks.reduce((n, [, v]) => n + 8 + v.length + (v.length % 2), 0));
  const view = new DataView(data);
  const write = (i, name) => new Uint8Array(data, i, 4).set(new TextEncoder().encode(name));
  write(0, 'RIFF');
  view.setUint32(4, data.byteLength - 8, true);
  write(8, 'WAVE');
  let offset = 12;
  for (const [name, values] of chunks) {
    write(offset, name);
    view.setUint32(offset + 4, values.length, true);
    new Uint8Array(data, offset + 8, values.length).set(values);
    offset += 8 + values.length + (values.length % 2);
  }
  return data;
}

const inst = ['inst', [64, 0, 0, 60, 72, 1, 50]];
const smpl = ['smpl', new Uint8Array(36)];
smpl[1][12] = 62;

test('RIFF key and velocity mapping respects padding, size limits and sampler unity note', () => {
  const expected = { root: 62, lo: 60, hi: 72, vlo: 1 / 127, vhi: 50 / 127 };
  const parse = (data) => sampleMapping({ name: 'Test.wav', data }).zone;
  const data = riff(['data', [1, 2, 3]], inst, smpl);
  assert.deepEqual(parse(data), expected);
  assert.deepEqual(parse(riff(smpl, inst)), expected);
  assert.deepEqual(parse(riff(inst)), { ...expected, root: 64 });
  assert.deepEqual(parse(riff(['inst', [0, 0, 0, 0, 127, 0, 127]])), { root: 0 });
  assert.deepEqual(parse(riff(['inst', [129, 0, 0, 40, 27, 0, 129]], ['smpl', [1, 2]])), {});
  for (let i = 0; i < data.byteLength; i++) assert.doesNotThrow(() => parse(data.slice(0, i)));
  new DataView(data).setUint32(4, 12, true);
  assert.deepEqual(parse(data), {});
  new DataView(data).setUint32(4, data.byteLength - 8, true);
  new DataView(data).setUint32(16, 0xffffffff, true);
  assert.deepEqual(parse(data), {});
});

test('tagged library names use studio octaves without confusing the high split key for the root', async () => {
  const read = zoneReader();
  const tagged = { name: 'Room_take_C5+KA4-F#5+V64-126+TG1.wav', data: riff(inst) };
  assert.deepEqual(await read(tagged), { root: 60, lo: 57, hi: 66, vlo: 64 / 127, vhi: 126 / 127 });
  assert.deepEqual(await read({ name: 'Bass-C0+V0-127+KC0-G10.flac' }), { root: 0, lo: 0, hi: 127, vlo: 0, vhi: 1 });
  assert.deepEqual(await read({ name: 'Flute_Db4+V0-50.wav' }), { root: 49, vlo: 0, vhi: 50 / 127 });
  assert.deepEqual(await read({ name: 'Room_C4.wav' }, () => null), { root: 60 });
  assert.deepEqual(await read({ name: 'Room_C4+mic.wav' }, () => null), { root: 60 });
  assert.deepEqual(await read({ name: 'Room_KC2-B6+V100-127.wav' }, () => null), { root: 60, lo: 24, hi: 83, vlo: 100 / 127, vhi: 1 });
  assert.deepEqual(await read({ name: 'Room_KC5-B4+V99-20.wav' }, () => null), { root: 60 });
});

test('adding library samples adjusts automatic splits but preserves custom ranges', () => {
  const previous = [{ sampleId: 1, root: 48, lo: 0, hi: 60 }, { sampleId: 2, root: 72, lo: 65, hi: 90 }];
  const extra = [{ sampleId: 3, root: 60 }, { sampleId: 4, root: 93, lo: 90, hi: 100 }];
  const result = appendZones(previous, extra);
  assert.deepEqual(result.map((z) => [z.sampleId, z.lo, z.hi]), [[1, 0, 54], [3, 55, 66], [2, 65, 90], [4, 90, 100]]);
  assert.equal(previous[0].hi, 60);
  assert.equal(extra[0].lo, undefined);
});

test('MCP set_zones accepts metadata, explicit overrides and opt-out without changing the sample bank', async () => {
  const app = makeApp();
  const { store } = app;
  const sample = store.addSample('Grand_E5+KC5-G5+V1-63.wav', riff(inst));
  const channel = store._addChannel({ type: 'sampler', name: 'Grand', sampleId: sample }).id;
  const set = (zones, opts = {}) => call(app, 'set_zones', { zones, channel, ...opts });
  await set([{ sample }, { sample, root: 82, lo: 12, velocityMin: 0, velocityMax: 1 }]);
  assert.deepEqual(store.channel(channel).zones, [
    { sampleId: sample, root: 64, lo: 60, hi: 67, vlo: 1 / 127, vhi: 63 / 127 },
    { sampleId: sample, root: 82, lo: 12, hi: 67, vlo: 0, vhi: 1 },
  ]);
  const before = store.snapshot();
  await callFails(app, 'set_zones', { channel, zones: [{ sample, hi: 32 }] });
  assert.equal(store.snapshot(), before);
  await set([{ sample, root: 32 }], { useMetadata: false });
  assert.deepEqual(store.channel(channel).zones, [{ sampleId: sample, root: 32, lo: 0, hi: 127 }]);
  assert.ok(store.undo());
  assert.equal(store.snapshot(), before);
  assert.equal(store.samples.size, 1);
});
