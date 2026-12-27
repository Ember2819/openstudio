import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/audio/engine.js';

function session() {
  const engine = Object.assign(Object.create(Engine.prototype), {
    ctx: { currentTime: 4 }, voices: new Set(), clicks: new Set(), exclusive: new Map(), lastNote: new Map(), stepped: new Map(),
  });
  const add = (patch = {}) => {
    const stops = [];
    const v = {
      t0: 3, noteEnd: 8, end: 10, stops,
      out: { gain: { cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {} } },
      nodes: [{ stop(time) { stops.push(time); } }],
      release(time) { stops.push(time); },
      ...patch,
    };
    engine.voices.add(v);
    return v;
  };
  const many = (n, patch) => Array.from({ length: n }, () => add(patch));
  return { engine, add, many };
}

test('a loop wrap cuts sustained and pending song notes while leaving tails, kit hits and live input alone', () => {
  const { engine, add } = session();
  const held = add({ clipId: 10, sustained: true });
  const swung = add({ clipId: 22, t0: 4.1 });
  const tail = add({ clipId: 12, sustained: true, noteEnd: 3.9 });
  const hit = add({ clipId: 20, sustained: false });
  const input = add({ sustained: true });
  engine.cutHeld(4);
  assert.deepEqual(held.stops, [4.01]);
  assert.deepEqual(swung.stops, [4.01]);
  assert.ok([tail, hit, input].every((v) => !v.stops.length));
});

test('live voice pressure never detaches a long playlist recording from loop and mute handling', () => {
  const { engine, add, many } = session();
  const clip = add({ audio: true, clipId: 59, t0: 0 });
  many(160);
  engine._stealVoices(4);
  assert.ok(engine.voices.has(clip));
  assert.deepEqual(clip.stops, []);
  engine.cutPlaylist(new Set([59]), 4);
  assert.deepEqual(clip.stops, [4.01]);
});

test('voices with disjoint lifetimes do not steal one another in the lookahead window', () => {
  const { engine, many } = session();
  const past = many(160, { end: 4.05 });
  const future = many(160, { t0: 4.10 });
  engine._stealVoices(4.10);
  assert.ok([...past, ...future].every((v) => !v.stops.length));
  engine.ctx.currentTime = 4.06;
  assert.equal(engine.voiceCount, 160);
});

test('release tails go first at the exact strike time and a pending cut can still be brought forward', () => {
  const { engine, many, add } = session();
  const held = many(159);
  const tail = add({ noteEnd: 4 });
  const strike = add({ t0: 4.1 });
  engine._stealVoices(4.1);
  assert.equal(tail.cutAt, 4.1);
  assert.ok([...held, strike].every((v) => !v.stops.length));
  engine._stealVoices(4.1);
  assert.equal(tail.stops.length, 1);
  engine.killAll(0.005);
  assert.ok(Math.abs(tail.stops[0] - 4.11) < 1e-8);
  assert.equal(tail.stops[1], 4.01);
  assert.equal(engine.voiceCount, 0);
});

test('a full stop clears exclusive groups so the next take cannot choke a stale voice', () => {
  const { engine, add } = session();
  engine.exclusive.set('7:1', add());
  engine.killAll();
  assert.equal(engine.exclusive.size, 0);
});
