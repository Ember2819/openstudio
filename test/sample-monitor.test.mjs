import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleMonitor } from '../src/audio/sample-monitor.js';

function setup() {
  const sources = [];
  const node = () => ({
    connect(target) { this.target = target; return target; },
    disconnect() { this.target = null; },
  });
  const ctx = {
    currentTime: 10,
    createBufferSource() {
      const source = { ...node(),
        start(t, offset) { this.startTime = t; this.offset = offset; },
        stop(t) { this.stopTime = t; },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const gain = {
        cancelScheduledValues() {}, setTargetAtTime(v, t) { this.target = v; this.time = t; },
        setValueAtTime(v) { this.value = v; }, linearRampToValueAtTime(v) { this.value = v; },
      };
      return { ...node(), gain };
    },
  };
  const master = node();
  const engine = { ctx, track: (n) => n === 0 && { input: master }, ensure() {} };
  const ended = [];
  const player = sampleMonitor(engine, () => ended.push(ctx.currentTime));
  const buffer = { duration: 12, sampleRate: 48000 };
  return { player, buffer, sources, ctx, ended, master };
}

test('a short audition stops on the audio clock and does not truncate shorter sounds', () => {
  const { player, buffer, sources, ctx, ended, master } = setup();
  player.play(buffer, { limit: 5, gain: 0.5 });
  const [first] = sources;
  assert.equal(first.stopTime, 15);
  assert.equal(first.target.gain.time, 15 - 0.006);
  assert.equal(first.target.target.gain.value, 0.5);
  assert.equal(first.target.target.target, master);
  player.level(0.25);
  assert.equal(first.target.target.gain.target, 0.25);
  ctx.currentTime += 3;
  assert.equal(player.position(), 3);
  player.play(buffer, { start: 9, limit: 5 });
  assert.equal(sources[1].stopTime, undefined);
  first.onended();
  assert.equal(first.target, null);
  assert.deepEqual(ended, []);
  assert.equal(player.position(), 9);
  sources[1].onended();
  assert.deepEqual(ended, [13]);
  assert.equal(player.position(), null);
});

test('a loop wraps on the source timeline and a stopped source cannot end its successor', () => {
  const { player, buffer, sources, ctx, ended } = setup();
  player.play(buffer, { loop: true, start: 11, limit: 5 });
  ctx.currentTime += 37.5;
  assert.equal(player.position(), 0.5);
  assert.equal(sources[0].loop, true);
  assert.equal(sources[0].stopTime, undefined);
  player.stop();
  assert.equal(sources[0].stopTime, ctx.currentTime + 0.006);
  player.play(buffer, { start: 50 });
  assert.equal(sources[1].offset, 12 - 1 / 48000);
  sources[0].onended();
  assert.equal(player.playing, true);
  assert.deepEqual(ended, []);
  player.stop();
  player.stop();
  assert.equal(player.playing, false);
});
