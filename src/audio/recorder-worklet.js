// AudioWorklet that hands raw input frames to the main thread in batches (see recorder.js).
/* global AudioWorkletProcessor, registerProcessor, currentTime, sampleRate */
const BATCH = 4096;

class OpenStudioRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.alive = true;
    this.l = new Float32Array(BATCH);
    this.r = new Float32Array(BATCH);
    this.n = 0;
    this.t = 0;
    this.pending = [];
    this.port.onmessage = ({ data }) => {
      if (data === 'close') this.alive = false;
      else {
        this.pending.push(data);
        this.acknowledge(currentTime);
      }
    };
  }

  send() {
    if (!this.n) return;
    const l = this.l.subarray(0, this.n);
    const r = this.r.subarray(0, this.n);
    this.port.postMessage({ t: this.t, l, r }, [l.buffer, r.buffer]);
    this.l = new Float32Array(BATCH);
    this.r = new Float32Array(BATCH);
    this.n = 0;
  }

  acknowledge(time) {
    while (this.pending.length && this.pending[0].until <= time) {
      this.send();
      this.port.postMessage({ flushed: this.pending.shift().flush });
    }
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const l = input?.[0];
    const r = input?.[1] || l;
    if (l) {
      if (this.n && Math.abs((currentTime - this.t) * sampleRate - this.n) > 0.5) this.send();
      for (let i = 0; i < l.length;) {
        if (!this.n) this.t = currentTime + i / sampleRate;
        const take = Math.min(l.length - i, BATCH - this.n);
        this.l.set(l.subarray(i, i + take), this.n);
        this.r.set(r.subarray(i, i + take), this.n);
        this.n += take;
        i += take;
        if (this.n === BATCH) this.send();
      }
    }
    if (this.pending.length) this.acknowledge(currentTime + (l?.length ?? outputs?.[0]?.length ?? 128) / sampleRate);
    return this.alive;
  }
}

registerProcessor('openstudio-recorder', OpenStudioRecorder);
