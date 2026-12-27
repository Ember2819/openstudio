import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioRecorder, inputDelay } from '../src/audio/recorder.js';

class FakeNode {
  constructor() {
    this.port = { messages: [], postMessage: (data) => this.port.messages.push(data) };
    this.gain = { value: 1 };
  }
  connect(other) { return other; }
  disconnect() { this.disconnected = true; }
}
class FakeBuffer {
  constructor({ length, sampleRate, numberOfChannels }) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
  }
  getChannelData(i) { return this.data[i]; }
}
function setup() {
  const tracks = [];
  const devices = {
    getUserMedia: async () => {
      const t = { stop() { this.stopped = true; } };
      tracks.push(t);
      return { getTracks: () => [t] };
    },
  };
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: devices }, configurable: true });
  globalThis.AudioWorkletNode = FakeNode;
  globalThis.AudioBuffer = FakeBuffer;
  const ctx = {
    currentTime: 0, sampleRate: 8000, destination: {},
    createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
    audioWorklet: { addModule: async () => {} },
  };
  const rec = new AudioRecorder(ctx);
  return { ctx, devices, tracks, rec };
}

test('an input stream is closed on worklet or connection failure and a new attempt can succeed', async () => {
  const { ctx, tracks, rec } = setup();
  ctx.audioWorklet.addModule = async () => { throw new Error('Failed to load recorder'); };
  await assert.rejects(rec.arm(), /Failed to load/);
  assert.ok(tracks[0].stopped);
  assert.equal(rec.armed, false);
  ctx.audioWorklet.addModule = async () => {};
  ctx.createMediaStreamSource = () => { throw new Error('Source unavailable'); };
  await assert.rejects(rec.arm(), /Source unavailable/);
  assert.ok(tracks[1].stopped);
  assert.equal(rec.stream, null);
  ctx.createMediaStreamSource = () => new FakeNode();
  await rec.arm();
  assert.equal(rec.armed, true);
  rec.disarm();
  assert.ok(tracks.every((t) => t.stopped));
});

test('concurrent arms share one request and disarming cancels a late permission grant', async () => {
  const { tracks, rec } = setup();
  const first = rec.arm();
  const second = rec.arm();
  rec.disarm();
  await Promise.all([first, second]);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].stopped, true);
  assert.equal(rec.armed, false);
  assert.equal(rec.source, null);
});

test('an unavailable saved device falls back exactly once, with no stale selection', async () => {
  const { devices, tracks, rec } = setup();
  const get = devices.getUserMedia;
  const ids = [];
  devices.getUserMedia = async ({ audio }) => {
    ids.push(audio.deviceId?.exact);
    if (audio.deviceId) throw Object.assign(new Error('Gone'), { name: 'OverconstrainedError' });
    return get();
  };
  await rec.setDevice('removed');
  await rec.arm();
  assert.deepEqual(ids, ['removed', undefined]);
  assert.equal(rec.deviceId, '');
  rec.disarm();
  assert.ok(tracks[0].stopped);
});

test('a stop drains the last partial batch and an immediate restart keeps both takes separate', async () => {
  const { rec } = setup();
  await rec.arm();
  const port = rec.node.port;
  const send = (data) => port.onmessage({ data });
  rec.start(0);
  const first = rec.stop(0.125, 0.005);
  const end = port.messages.at(-1);
  assert.equal(end.until, 0.13);
  rec.start(0.125);
  const samples = Float32Array.from({ length: 2048 }, (_, i) => i);
  send({ t: 0, l: samples, r: samples });
  send({ flushed: end.flush });
  const a = await first;
  assert.equal(a.length, 1000);
  assert.equal(a.getChannelData(0)[0], 40);
  assert.equal(a.getChannelData(1)[999], 1039);
  assert.equal(rec.capturing, true);
  const second = rec.stop(0.25, 0.005);
  send({ flushed: port.messages.at(-1).flush });
  const b = await second;
  assert.equal(b.getChannelData(0)[0], 1040);
  assert.equal(b.getChannelData(1)[999], 2039);
  assert.equal(rec.capturing, false);
  rec.disarm();
  assert.equal(port.onmessage, null);
});

test('the real recorder worklet returns short takes at 8 kHz before a 4096-frame batch fills', async () => {
  let Worklet;
  const messages = [];
  globalThis.AudioWorkletProcessor = class { port = { postMessage: (data) => messages.push(data) }; };
  globalThis.registerProcessor = (_, cls) => { Worklet = cls; };
  globalThis.currentTime = 0;
  globalThis.sampleRate = 8000;
  await import('../src/audio/recorder-worklet.js');
  const w = new Worklet();
  const data = new Float32Array(128).fill(0.25);
  w.process([[data]]);
  w.port.onmessage({ data: { flush: 1, until: 0.03 } });
  assert.equal(messages.length, 0);
  globalThis.currentTime = 0.016;
  w.process([[data]]);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].l.length, 256);
  assert.equal(messages[0].r[255], 0.25);
  assert.equal(messages[1].flushed, 1);
});

test('disarm closes the pending input even if the worklet module is still loading', async () => {
  const { ctx, rec, tracks } = setup();
  let finish;
  ctx.audioWorklet.addModule = () => new Promise((resolve) => { finish = resolve; });
  const opening = rec.arm();
  await Promise.resolve();
  rec.disarm();
  assert.equal(tracks[0].stopped, true);
  finish();
  await opening;
  assert.equal(rec.armed, false);
});

test('a disconnected input is released once and a replacement can be armed', async () => {
  const { rec, tracks } = setup();
  const errors = [];
  rec.on('lost', (err) => errors.push(err.message));
  await rec.arm();
  const stale = tracks[0].onended;
  stale();
  assert.equal(rec.armed, false);
  assert.ok(tracks[0].stopped);
  await rec.arm();
  stale();
  assert.equal(rec.armed, true);
  assert.deepEqual(errors, ['The audio input disconnected']);
  rec.disarm();
});

test('recording compensation includes the monitored mix, output device and explicit offset', () => {
  const engine = {
    ctx: { sampleRate: 48000, baseLatency: 0.004, outputLatency: 0.02 },
    profile: { compressor: 288 }, timing: [{ end: 480 }],
  };
  assert.equal(inputDelay(engine), 0.04);
  assert.equal(inputDelay(engine, 15), 0.055);
  assert.equal(inputDelay(engine, -500), 0);
});

test('mono capture selects exactly one side, meters catch single frame peaks, and settings lock while recording', async () => {
  const { rec } = setup();
  await rec.arm();
  assert.equal(rec.setCorrection(501), false);
  assert.equal(rec.setLayout('sum'), false);
  for (const [mode, sample] of [['right', 1], ['left', -0.5]]) {
    assert.ok(rec.setLayout(mode));
    assert.ok(rec.setCorrection(13.5));
    rec.start(1);
    rec.receive({ t: 0, l: new Float32Array(128), r: new Float32Array(128) });
    assert.equal(rec.active.chunks.length, 0, 'the lead-in is discarded');
    const l = new Float32Array(128), r = new Float32Array(128);
    l[31] = -0.5;
    r[31] = 1;
    rec.receive({ t: 1, l, r });
    assert.deepEqual(rec.peaks, [0.5, 1]);
    assert.equal(rec.setLayout('stereo'), false);
    const result = rec.stop(1.016);
    assert.equal(rec.setCorrection(0), false, 'lock until the worklet responds');
    rec.receive({ flushed: rec.node.port.messages.at(-1).flush });
    const buffer = await result;
    assert.equal(buffer.numberOfChannels, 1);
    assert.equal(buffer.length, 128);
    assert.equal(buffer.getChannelData(0)[31], sample);
  }
  rec.disarm();
  assert.deepEqual(rec.peaks, [0, 0]);
});
