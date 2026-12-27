import test from 'node:test';
import assert from 'node:assert/strict';
import { clipBlocks } from '../src/audio/clipblocks.js';
import { stretchBuffer } from '../src/audio/stretchbuffer.js';
import { Engine } from '../src/audio/engine.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≈ ' + b);

test('fractional seeks and rate changes yield contiguous intervals and exact source positions', () => {
  const stream = { span: 35127, sampleRate: 44100, duration: 35127 * 100 / 44100, count: 100 };
  const cut = stream.span / stream.sampleRate;
  for (const offset of [0, 0.0001, cut, cut + 0.4, 7 * cut - 1e-5]) {
    const rates = [{ time: cut, rate: 0.7 }, { time: 1.15, rate: 2.3 }, { time: 6.1, rate: 1.25 }];
    const blocks = [...clipBlocks(stream, offset, 36.125, 1, rates)];
    let t = 0, pos = offset;
    for (const part of blocks) {
      close(part.start, t);
      close(part.index * cut + part.offset, pos);
      assert.equal(part.rate, rates.findLast((r) => r.time <= t + 1e-9)?.rate ?? 1);
      assert.ok(part.end > t);
      assert.ok(part.offset + (part.end - t) * part.rate <= cut + 1e-8);
      pos += (part.end - t) * part.rate;
      t = part.end;
    }
    close(t, 36.125);
  }
});

test('a stretch plan reads only requested blocks, shares repeated reads, and keeps reverse trims in bounds', (t) => {
  class Buffer {
    constructor({ numberOfChannels, length, sampleRate }) {
      Object.assign(this, { numberOfChannels, length, sampleRate, duration: length / sampleRate });
      this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(i) { return this.channels[i]; }
    copyToChannel(data, i) { this.channels[i].set(data); }
  }
  const prior = globalThis.AudioBuffer;
  t.after(() => { globalThis.AudioBuffer = prior; });
  globalThis.AudioBuffer = Buffer;
  const src = new Buffer({ numberOfChannels: 1, length: 7 * 8000, sampleRate: 8000 });
  const pcm = src.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) pcm[i] = i / 8000;
  let reads = 0;
  src.getChannelData = () => { reads++; return pcm; };
  const stream = stretchBuffer(src, 1, null, { from: 1, to: 6, reverse: true });
  assert.equal(stream.count, 5);
  assert.equal(reads, 0);
  const mid = stream.block(2);
  assert.equal(mid.getChannelData(0)[0], pcm[4 * 8000 - 1]);
  assert.equal(mid.getChannelData(0)[7999], pcm[3 * 8000]);
  assert.equal(stream.block(2), mid);
  assert.equal(reads, 1);
  const long = stretchBuffer(src, 0.0025, null);
  assert.equal(long.count, 2800);
  const tail = long.block(2799);
  assert.ok(tail.length <= 8032);
  assert.equal(tail.getChannelData(0)[7999], pcm.at(-1));
  assert.equal(reads, 2);
});

test('a scheduled loop cut never extends an earlier block or queues abandoned audio', () => {
  const scheduled = [], made = [], reads = [];
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {} };
  const engine = {
    ctx: {
      sampleRate: 8000, currentTime: 0, createGain: () => ({ gain: param, connect() {} }),
      createBufferSource() {
        const node = { playbackRate: {}, connect() {}, start(when) { this.when = when; }, stop(when) { this.until = when; } };
        made.push(node);
        return node;
      },
    },
    store: { project: { mixer: [{}] } },
    voices: new Set(), track: () => ({ source: {} }),
    atRenderTime: (when, fn) => scheduled.push({ when, fn }),
  };
  const stream = { span: 8000, sampleRate: 8000, count: 5, duration: 5, block: (i) => { reads.push(i); return {}; } };
  Engine.prototype.playAudio.call(engine, stream, 0, 0, 0, 5, 1, { rates: [{ time: 0.075, rate: 0.75 }] });
  assert.deepEqual(reads, [0, 0]);
  assert.equal(made[0].until, 0.075);
  assert.equal(made[1].when, 0.075);
  Engine.prototype.cutAudio.call(engine, 0.11);
  assert.equal(made[0].until, 0.075);
  close(made[1].until, 0.12);
  assert.equal(scheduled.length, 1);
  engine.ctx.currentTime = scheduled[0].when;
  scheduled[0].fn();
  assert.equal(made.length, 2);
  assert.deepEqual(reads, [0, 0]);
});
