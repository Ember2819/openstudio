import test from 'node:test';
import assert from 'node:assert/strict';
import { faderToGain, channelGain } from '../src/util.js';
import { Store } from '../src/state.js';
import { scheduleStep } from '../src/audio/transport.js';
import { applyTarget, normToValue } from '../src/automation.js';
import { Engine } from '../src/audio/engine.js';

function setup() {
  const s = new Store();
  s.project.mode = 'song';
  const ch = s.selectedChannel;
  for (const [p, start] of [[60, 0], [64, 0.5], [67, 1], [71, 6]]) s.addNote(s.currentPattern, ch.id, { s: start, p, l: 0.25 });
  const notes = [], mix = [], fx = [];
  const gain = {
    setValueAtTime(v, t) { mix.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { mix.push(['ramp', v, t]); },
    cancelScheduledValues(t) { mix.push(['cancel', t]); },
  };
  const engine = {
    store: s, ctx: { currentTime: 0 },
    offline: true,
    playNote(c, p) { notes.push([p, c.params.cutoff]); },
    track: () => ({ fader: { gain }, pan: { pan: gain } }),
    setEffectParam: (...args) => fx.push(args),
  };
  const add = (target, start, len, points) => {
    const a = s.addAutomation({ name: 'test', target, len });
    a.points = points;
    return s.addClip({ type: 'auto', track: 0, start, len, autoId: a.id });
  };
  const pattern = () => s.addClip({ pat: s.currentPattern.id, track: 1, start: 0, len: 8 });
  const play = (step = 0) => scheduleStep(s, engine, step, 0, 0.125, { first: true });
  return { s, ch, engine, gain, notes, mix, fx, add, pattern, play };
}

test('channel automation is evaluated per note, independent of clip order, and never changes saved parameters', () => {
  for (const order of ['pattern first', 'automation first']) {
    const { s, ch, add, pattern, play, notes } = setup();
    const target = { kind: 'chparam', id: ch.id, key: 'cutoff' };
    if (order === 'pattern first') pattern();
    add(target, 0, 2, [{ x: 0, y: 0 }, { x: 1, y: 1 }]);
    if (order === 'automation first') pattern();
    const before = s.snapshot();
    play();
    assert.equal(s.snapshot(), before);
    assert.deepEqual(notes, [[60, normToValue(s, target, 0)], [64, normToValue(s, target, 0.5)]]);
    play(6);
    assert.deepEqual(notes.at(-1), [71, normToValue(s, target, 1)], 'a seek chases the last value');
  }
});

test('controls reach hold jumps at fractional keyframes, including the final value at the end of the clip', () => {
  const { add, pattern, play, mix } = setup();
  add({ kind: 'mixer', track: 1, param: 'pan' }, 0, 1, [{ x: 0, y: 0, curve: 'hold' }, { x: 0.5, y: 1, curve: 'hold' }, { x: 1, y: 0.5 }]);
  pattern();
  play();
  assert.ok(mix.some(([op, v, at]) => op === 'set' && v === 1 && at === 0.0625));
  assert.ok(mix.some(([op, v, at]) => op === 'set' && v === 0 && at === 0.125));
});

test('after a seek the latest active clip wins, including its offset and held value', () => {
  const { add, pattern, play, mix } = setup();
  const target = { kind: 'mixer', track: 1, param: 'pan' };
  const recent = add(target, 1, 1, [{ x: 0, y: 0.5 }, { x: 2, y: 1 }]);
  recent.offset = 1;
  add(target, 0, 8, [{ x: 0, y: 0 }]);
  pattern();
  play(6);
  assert.deepEqual(mix[0], ['set', 1, 0]);
});

test('stopping cancels pending FX writes and restores automation without touching a replacement effect', async () => {
  const { s, engine, fx, gain, mix } = setup();
  const t = { kind: 'fx', track: 2, slot: 0, key: 'mix' };
  s.project.mixer[2].fx[0] = { type: 'delay', params: { mix: 0.3 }, on: true };
  // Exercise the same automation lifetime and scheduler as a live Engine, without a device.
  Object.setPrototypeOf(engine, Engine.prototype);
  Object.assign(engine, { offline: false, levels: new WeakMap([[gain, 0.8]]), voices: new Set(), clicks: new Set(), lastNote: new Map(), exclusive: new Map([['zone', {}]]), stepped: new Map() });
  applyTarget(s, engine, { kind: 'mixer', track: 1, param: 'vol' }, 0.3, 0, 0.9, 1);
  applyTarget(s, engine, t, 0.4, 0);
  applyTarget(s, engine, t, 0.9, 0.03);
  engine.killAll();
  assert.equal(engine.exclusive.size, 0);
  s.project.mixer[2].fx[0] = { type: 'reverb', params: { mix: 0.2 }, on: true };
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(fx, [[2, 0, 'mix', 0.4], [2, 0, 'mix', 0.3]]);
  assert.deepEqual(mix.slice(-2), [['cancel', 0], ['set', 0.8, 0]]);
});

test('an evicted level cache does not strand automated gain, pan, send and blend controls', () => {
  const { s, engine, gain, mix } = setup();
  const dry = { cancelScheduledValues() {}, setValueAtTime(v) { this.value = v; } };
  const ch = s.selectedChannel;
  const p = s.project.mixer[1];
  p.pan = -0.27;
  p.vol = 0.4;
  p.sends[2] = 0.3;
  p.fx[0] = { type: 'delay', on: true, wet: 0.23, params: {} };
  Object.setPrototypeOf(engine, Engine.prototype);
  Object.assign(engine, { offline: false, levels: new WeakMap(),
    channelNodes: new Map([[ch.id, { gain: { gain } }]]),
    sendNodes: new Map([['1:2', { node: { gain } }]]),
    fxInstances: new Map([['1:0', { blend: { wet: { gain }, dry: { gain: dry } } }]]),
  });
  for (const [target, expected] of [
    [{ kind: 'mixer', track: 1, param: 'pan' }, p.pan],
    [{ kind: 'mixer', track: 1, param: 'vol' }, faderToGain(p.vol)],
    [{ kind: 'channel', id: ch.id, param: 'vol' }, channelGain(ch.vol)],
    [{ kind: 'send', track: 1, to: 2 }, faderToGain(0.3)],
    [{ kind: 'slotMix', track: 1, slot: 0 }, 0.23],
  ]) {
    engine.levels.delete(gain);
    applyTarget(s, engine, target, 0.17, 0);
    engine.levels.delete(gain);
    engine.resetAutomation();
    assert.deepEqual(mix.at(-1), ['set', expected, 0]);
  }
  assert.equal(dry.value, 0.77);
  applyTarget(s, engine, { kind: 'mixer', track: 1, param: 'pan' }, 0.84, 0);
  engine.levels.set(gain, 0.33);
  engine.resetAutomation();
  assert.deepEqual(mix.at(-1), ['set', 0.33, 0]);
});
