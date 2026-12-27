// Audio input recording: an input device is opened when recording is armed, an AudioWorklet copies its frames, and
// a take is the audio between two audio-clock times. Raw PCM (not MediaRecorder), so takes are lossless and line up
// with the song to the sample.
import { Emitter } from '../util.js';

const DEVICE_KEY = 'openstudio.audioInput';
const LAYOUT_KEY = 'openstudio.audioLayout';
const OFFSET_KEY = 'openstudio.inputCorrection';
const MODES = ['stereo', 'left', 'right'];
const validOffset = (ms) => Number.isFinite(ms) && ms >= -500 && ms <= 500;

/** Align a performance to the sound the player heard. The graph and
 * device delay are separate. Keep the correction fixed during a take. */
export function inputDelay(engine, correction = 0) {
  const { ctx } = engine;
  const device = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
  const frames = (engine.timing?.[0]?.end || 0) + (engine.profile?.compressor || 0);
  return Math.max(0, device + frames / ctx.sampleRate + correction / 1000);
}

const worklets = new WeakMap();
function loadWorklet(ctx) {
  if (!worklets.has(ctx)) {
    const loaded = ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    worklets.set(ctx, loaded);
    loaded.catch(() => worklets.delete(ctx));
  }
  return worklets.get(ctx);
}

// Use the same stereo upmix as the worklet before selecting one side.
// Disconnect just this branch when the monitor moves to a different strip.
function monitorLink(input, ctx, dest, layout) {
  input.disconnectMonitor?.();
  input.disconnectMonitor = null;
  if (!dest || !input.source) return;
  const source = input.source;
  if (layout === 'stereo') {
    source.connect(dest);
    input.disconnectMonitor = () => source.disconnect(dest);
    return;
  }
  const stereo = ctx.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  const split = ctx.createChannelSplitter(2);
  source.connect(stereo).connect(split);
  split.connect(dest, layout === 'right' ? 1 : 0);
  input.disconnectMonitor = () => { source.disconnect(stereo); stereo.disconnect(); split.disconnect(); };
}

function closeInput(input) {
  const { stream, source, node, sink } = input;
  input.disconnectMonitor?.();
  input.disconnectMonitor = null;
  for (const track of stream?.getTracks() ?? []) {
    track.onended = null;
    track.stop();
  }
  if (node) {
    node.onprocessorerror = node.port.onmessage = null;
    node.port.postMessage('close');
  }
  source?.disconnect();
  node?.disconnect();
  sink?.disconnect();
}

export class AudioRecorder extends Emitter {
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.stream = null;
    this.source = null;
    this.node = null;
    this.sink = null;
    this.generation = 0;
    this.opening = null;
    this.active = null;
    this.finishing = new Map();
    this.nextFlush = 1;
    this.level = 0; // recent input peak, for meters
    this.levels = [0, 0];
    this.peaks = [0, 0];
    const layout = globalThis.localStorage?.getItem(LAYOUT_KEY);
    this.layout = MODES.includes(layout) ? layout : 'stereo';
    const offset = Number(globalThis.localStorage?.getItem(OFFSET_KEY));
    this.correction = validOffset(offset) ? offset : 0;
    this.deviceId = globalThis.localStorage?.getItem(DEVICE_KEY) || '';
    this.known = []; // last device list, for menus (which must be built synchronously)
    this.refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', () => this.refreshDevices());
  }

  refreshDevices() {
    return this.devices().then((list) => {
      this.known = list;
      this.emit('devices');
      return list;
    }, () => this.known);
  }

  get armed() { return !!this.node; }
  get capturing() { return !!this.active || this.finishing.size > 0; }

  /**
   * Hear the input through a mixer track's input (its effects, fader and routing), or stop with null. `dest` is that
   * track's input node; it is remembered and reconnected whenever the device is (re)armed.
   */
  monitor(dest) {
    monitorLink(this, this.ctx, dest, this.layout);
    this.monitorDest = dest;
    this.emit('change');
  }

  setLayout(mode) {
    if (this.capturing || !MODES.includes(mode)) return false;
    if (this.layout === mode) return true;
    monitorLink(this, this.ctx, this.monitorDest, mode);
    this.layout = mode;
    globalThis.localStorage?.setItem(LAYOUT_KEY, mode);
    this.emit('change');
    return true;
  }

  setCorrection(ms) {
    if (this.capturing || !validOffset(ms)) return false;
    this.correction = ms;
    globalThis.localStorage?.setItem(OFFSET_KEY, String(ms));
    this.emit('change');
    return true;
  }

  /** Audio inputs the browser can see (labels need permission, so they may be blank until the first arm). */
  async devices() {
    const list = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
    return list.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, name: d.label || `Input ${i + 1}` }));
  }

  async setDevice(id) {
    if (this.capturing || this.deviceId === id) return;
    this.deviceId = id || '';
    globalThis.localStorage?.setItem(DEVICE_KEY, this.deviceId);
    if (this.armed || this.opening) {
      this.disarm();
      try { await this.arm(); }
      catch (err) { this.emit('lost', err); }
    }
    this.emit('change');
  }

  /** Open the input device and start listening (nothing is kept until start()). */
  arm() {
    if (this.armed) return Promise.resolve();
    if (this.opening) return this.opening;
    const generation = ++this.generation;
    this.opening = this.open(generation).finally(() => {
      if (generation === this.generation) this.opening = null;
    });
    return this.opening;
  }

  async open(generation) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Audio input is not available here');
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
    if (this.deviceId) audio.deviceId = { exact: this.deviceId };
    const input = {};
    try {
      try {
        input.stream = await navigator.mediaDevices.getUserMedia({ audio });
      } catch (err) {
        if (generation !== this.generation) return;
        if (!audio.deviceId || err.name !== 'OverconstrainedError') throw err;
        delete audio.deviceId;
        this.deviceId = '';
        globalThis.localStorage?.removeItem(DEVICE_KEY);
        input.stream = await navigator.mediaDevices.getUserMedia({ audio });
      }
      if (generation !== this.generation) return;
      this.preparing = input;
      await loadWorklet(this.ctx);
      if (generation !== this.generation) return;
      input.source = this.ctx.createMediaStreamSource(input.stream);
      input.node = new AudioWorkletNode(this.ctx, 'openstudio-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit' });
      input.sink = this.ctx.createGain();
      input.sink.gain.value = 0; // keep the worklet in the graph without playing the input
      input.source.connect(input.node).connect(input.sink).connect(this.ctx.destination);
      monitorLink(input, this.ctx, this.monitorDest, this.layout);
      input.node.port.onmessage = ({ data }) => this.receive(data);
      const lost = () => {
        if (generation !== this.generation) return;
        this.emit('lost', new Error('The audio input disconnected'));
        // A listener may have stopped the transport to keep the last take.
        // Allow the finishing worklet to send the partial batch before closing.
        if (!this.finishing.size) this.disarm();
      };
      input.node.onprocessorerror = lost;
      for (const track of input.stream.getTracks()) {
        if (track.readyState === 'ended') throw new Error('The audio input disconnected');
        track.onended = lost;
      }
      this.preparing = null;
      Object.assign(this, input);
      this.refreshDevices(); // labels are visible now we have permission
      this.emit('change');
    } catch (err) {
      if (generation !== this.generation) return;
      if (err.name === 'NotAllowedError') throw new Error('Access to the audio input was refused', { cause: err });
      if (err.name === 'NotFoundError') throw new Error('No audio input device was found', { cause: err });
      throw err;
    } finally {
      if (this.preparing === input) this.preparing = null;
      if (input.stream && this.stream !== input.stream) closeInput(input);
    }
  }

  receive(data) {
    if ('flushed' in data) {
      this.finishing.get(data.flushed)?.done();
      return;
    }
    const { l, r } = data;
    // Check every frame, including short attacks between meter updates.
    let left = 0, right = 0;
    for (let i = 0; i < l.length; i++) {
      left = Math.max(left, Math.abs(l[i]));
      right = Math.max(right, Math.abs(r[i]));
    }
    this.peaks[0] = Math.max(this.peaks[0], left);
    this.peaks[1] = Math.max(this.peaks[1], right);
    this.levels[0] = Math.max(left, this.levels[0] * 0.7);
    this.levels[1] = Math.max(right, this.levels[1] * 0.7);
    this.level = Math.max(this.levels[0], this.levels[1]);
    // A batch can span the end of one take and the beginning of the next.
    // Count-in can last several bars. Do not retain batches of the
    // pre-roll, even if the microphone is already monitoring.
    if (this.active && data.t + l.length / this.ctx.sampleRate > this.active.from) this.active.chunks.push(data);
    for (const { take } of this.finishing.values()) take.chunks.push(data);
  }

  disarm() {
    this.generation++;
    this.opening = null;
    if (this.preparing) {
      closeInput(this.preparing);
      this.preparing.stream = null;
      this.preparing = null;
    }
    if (!this.node) return;
    closeInput(this);
    this.stream = this.source = this.node = this.sink = null;
    this.active = null;
    for (const { done } of this.finishing.values()) done();
    this.level = 0;
    this.levels.fill(0);
    this.peaks.fill(0);
    this.emit('change');
  }

  /** Keep everything from audio-clock time 'from' on. */
  start(from) {
    if (this.armed && !this.active) this.active = { from, layout: this.layout, chunks: [] };
  }

  /** Drain the worklet through the latency-adjusted end, leaving start() free to begin another take immediately. */
  async stop(to = this.ctx.currentTime, latency = 0) {
    const take = this.active;
    this.active = null;
    if (!take || to <= take.from) return null;
    const until = to + latency;
    const flush = this.nextFlush++;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.finishing.delete(flush);
        resolve();
      };
      // A suspended context or disconnected device might never acknowledge.
      const timer = setTimeout(done, 500 + latency * 1000);
      this.finishing.set(flush, { take, done });
      this.node.port.postMessage({ flush, until });
    });
    const sr = this.ctx.sampleRate;
    const from = take.from + latency;
    const frames = Math.round((until - from) * sr);
    if (frames <= 0 || !take.chunks.length) return null;
    const stereo = take.layout === 'stereo';
    const out = new AudioBuffer({ numberOfChannels: stereo ? 2 : 1, length: frames, sampleRate: sr });
    const L = out.getChannelData(0);
    const R = stereo ? out.getChannelData(1) : null;
    for (const c of take.chunks) {
      const at = Math.round((c.t - from) * sr);
      const start = Math.max(0, -at);
      const end = Math.min(c.l.length, frames - at);
      if (start >= end) continue;
      const samples = take.layout === 'right' ? c.r : c.l;
      L.set(samples.subarray(start, end), at + start);
      if (R) R.set(c.r.subarray(start, end), at + start);
    }
    return out;
  }
}
