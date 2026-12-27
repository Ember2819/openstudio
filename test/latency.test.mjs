import test from 'node:test';
import assert from 'node:assert/strict';
import { mixerLatency, alignLink } from '../src/audio/latency.js';
import { mixerRouting } from '../src/audio/routing.js';
import { blankProject } from '../src/state.js';

const profile = { compressor: 288, oversample: 192, crossover: 400 };
const fx = (type, source) => ({ type, params: { source }, on: true });

test('parallel paths through nested returns and the master wait only for the slowest input', () => {
  const { mixer: m } = blankProject();
  m[4].fx[0] = fx('compressor');
  m[4].sends = { 2: 0.4, 3: 0.7 };
  m[2].fx[0] = fx('limiter');
  m[2].sends[3] = 0.8;
  m[3].fx[0] = fx('distortion');
  m[0].fx[0] = fx('multiband');
  m[6].fx[0] = fx('limiter');
  m[6].fx[0].on = false;
  const t = mixerLatency(m, new Map(), profile);
  assert.equal(t[4].end, 288);
  assert.equal(t[2].end, 288 + 288 + 192);
  assert.equal(t[3].start, t[2].end);
  assert.equal(t[3].end, 960);
  assert.equal(t[0].start, 960);
  assert.equal(t[0].end, 1648);
  assert.equal(t[6].end, 0);
  const pass = mixerLatency(m, new Map(), profile, new Set([0, 3]), 8192);
  assert.equal(pass[3].end, 192);
  assert.equal(pass[0].start, 8192);
  assert.equal(pass[0].end, 8880);
});

test('a sidechain arrives at the appropriate slot, including effects before the key input', () => {
  const { mixer: m } = blankProject();
  m[2].fx[0] = fx('limiter');
  m[2].master = false;
  m[1].fx[0] = fx('distortion');
  m[1].fx[5] = fx('sidechain', 2);
  m[1].fx[6] = fx('compressor');
  const t = mixerLatency(m, mixerRouting(m).keys, profile);
  assert.equal(t[2].end, 480);
  assert.equal(t[1].start, 288);
  assert.equal(t[1].start + t[1].slots[5].offset, t[2].end);
  assert.equal(t[1].end, 768);
  m[1].sends[2] = 0.8;
  const blocked = mixerLatency(m, mixerRouting(m).keys, profile);
  assert.equal(blocked[1].start, 0);
  assert.equal(blocked[0].start, 480);
  assert.equal(blocked[2].end, 960);
});

test('static paths keep their buffers and removed connections release the old delay node', () => {
  const node = () => ({
    outputs: new Set(), delayTime: { value: 0 },
    connect(to) { this.outputs.add(to); return to; },
    disconnect(to) { if (to) this.outputs.delete(to); else this.outputs.clear(); },
  });
  const ctx = { sampleRate: 48000, createDelay: node };
  const a = node(), b = node(), c = node();
  const initial = alignLink(ctx, null, a, b, 288);
  const direct = alignLink(ctx, null, a, c, 0);
  assert.equal(initial.delay.delayTime.value, 0.006);
  assert.equal(alignLink(ctx, initial, a, b, 288), initial);
  const switched = alignLink(ctx, initial, a, b, 0);
  assert.equal(initial.delay.outputs.size, 0);
  assert.deepEqual(a.outputs, new Set([b, c]));
  assert.equal(alignLink(ctx, switched, null, null, 0), null);
  assert.deepEqual(a.outputs, new Set([c]));
  assert.equal(direct.delay, null);
});
