// Durations in sixteenth notes. "free" keeps the saved millisecond
// setting intact when switching in and out of tempo sync.
export const ECHO_STEPS = {
  '1/32': 0.5, '1/32 dotted': 0.75,
  '1/16 triplet': 2 / 3, '1/16': 1, '1/16 dotted': 1.5,
  '1/8 triplet': 4 / 3, '1/8': 2, '1/8 dotted': 3,
  '1/4 triplet': 8 / 3, '1/4': 4, '1/4 dotted': 6,
  '1/2 triplet': 16 / 3, '1/2': 8, '1/2 dotted': 12, '1/1': 16,
};
export const delayMs = (params, bpm) => ECHO_STEPS[params.sync] ? ECHO_STEPS[params.sync] * 15000 / bpm : params.time;

// A single stereo memory keeps both sides on exactly the same clock.
// Ping-pong feeds a mono sum into the left channel, then swaps the two
// feedback channels after each pass through the filter and level control.
export function createDelay(ctx, p, m) {
  const pre = ctx.createDelay(0.1);
  const stereo = ctx.createGain(), mono = ctx.createGain();
  const centre = ctx.createGain(), left = ctx.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  m.input.connect(pre);
  pre.connect(stereo);
  pre.connect(mono).connect(centre);
  const send = ctx.createChannelMerger(2);
  mono.connect(left).connect(send, 0, 0);

  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  // Low-pass Q is specified in dB. The native default of +1 dB has a
  // resonant peak that can amplify each successive repeat, even at 80%
  // feedback. A Butterworth response never exceeds unity.
  tone.Q.value = 20 * Math.log10(Math.SQRT1_2);
  tone.connect(m.wet).connect(m.output);
  const straight = ctx.createGain(), cross = ctx.createGain();
  tone.connect(straight);
  const split = ctx.createChannelSplitter(2), swap = ctx.createChannelMerger(2);
  tone.connect(cross).connect(split);
  split.connect(swap, 0, 1);
  split.connect(swap, 1, 0);

  const feeds = [stereo, centre, send, straight, swap];
  let delay, capacity = 0, offset = 0, base = 0.125, step = base, scheduled;
  function allocate() {
    // Reserve the entire automation range (40–240 BPM) for a synced
    // division. Free delays need only 1.2 s, even on a 10 BPM project.
    const needed = Math.max(1.2, (ECHO_STEPS[p.sync] ?? 0) * Math.max(0.375, base));
    if (capacity >= needed) return;
    if (delay) {
      delay.disconnect();
      for (const feed of feeds) feed.disconnect();
    }
    capacity = needed + 0.01;
    delay = ctx.createDelay(capacity);
    delay.channelCount = 2;
    delay.channelCountMode = 'explicit';
    for (const feed of feeds) feed.connect(delay);
    delay.connect(tone);
  }
  function seconds() {
    const division = ECHO_STEPS[p.sync];
    return Math.max(0, (division ? division * step : p.time / 1000) - offset);
  }
  function retime() {
    allocate();
    const time = ctx.currentTime;
    delay.delayTime.cancelScheduledValues(time);
    delay.delayTime.setValueAtTime(scheduled = seconds(), time);
  }
  function routing() {
    const ping = p.mode === 'ping-pong';
    stereo.gain.value = p.mode === 'stereo' ? 1 : 0;
    centre.gain.value = p.mode === 'mono' ? 1 : 0;
    left.gain.value = ping ? 1 : 0;
    straight.gain.value = ping ? 0 : p.feedback;
    cross.gain.value = ping ? p.feedback : 0;
  }
  function filter() {
    tone.frequency.value = Math.min(p.tone, ctx.sampleRate * 0.49);
  }
  routing();
  filter();
  retime();
  m.setMix(p.mix);
  return {
    input: m.input, output: m.output, params: p,
    get milliseconds() { return 1000 * (delay.delayTime.value + offset); },
    // Shorten the memory by the measured feedback overhead and put
    // that time on the send so the very first tap stays in place.
    calibrate(frames, bpm) {
      const extra = (frames || 0) / ctx.sampleRate, duration = 15 / bpm;
      if (extra === offset && base === duration) return;
      pre.delayTime.value = offset = extra;
      base = step = duration;
      retime();
    },
    onStep(index, time, duration) {
      step = duration;
      if (p.sync === 'free' || scheduled === seconds()) return;
      delay.delayTime.setValueAtTime(scheduled = seconds(), Math.max(time, ctx.currentTime));
    },
    reset() { step = base; if (p.sync !== 'free') retime(); },
    set(key, value) {
      if (p[key] === value) return;
      p[key] = value;
      if (key === 'sync' || key === 'time' && p.sync === 'free') retime();
      if (key === 'mode' || key === 'feedback') routing();
      if (key === 'tone') filter();
      if (key === 'mix') m.setMix(value);
    },
    dispose() {
      for (const node of [m.input, pre, stereo, mono, centre, left, send, delay, tone, straight, cross, split, swap]) node.disconnect();
    },
  };
}
