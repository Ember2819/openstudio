// Symmetric finite impulse responses share one fixed delay. At the
// lowest supported crossover (60 Hz) the radius is half a period.
export const crossoverFrames = (rate) => Math.ceil(rate / 120);

// The unit-sum raised cosine of integer radius r has gain 1/2 at
// rate / (2r). Interpolate adjacent widths by their actual gains at the
// requested frequency. Reflect the complementary response above rate/4.
function tap(i, r) { return (1 + Math.cos(Math.PI * i / r)) / (2 * r); }

function gainAt(r, w) {
  let value = tap(0, r);
  for (let i = 1; i < r; i++) value += 2 * tap(i, r) * Math.cos(w * i);
  return value;
}

export function crossoverKernel(rate, cutoff) {
  const center = crossoverFrames(rate);
  const taps = new Float32Array(center * 2 + 1);
  const high = cutoff > rate / 4;
  const f = Math.max(60, high ? rate / 2 - cutoff : cutoff);
  const radius = Math.floor(rate / (2 * f));
  const w = 2 * Math.PI * f / rate;
  const g = gainAt(radius, w), next = gainAt(radius + 1, w);
  const blend = Math.max(0, Math.min(1, (g - 0.5) / (g - next)));
  for (let i = 0; i <= radius; i++) {
    const v = (1 - blend) * tap(i, radius) + blend * tap(i, radius + 1);
    taps[center + i] = taps[center - i] = high && i % 2 === 0 ? -v : v;
  }
  if (high) taps[center] += 1;
  return taps;
}

/** Crossfade only after the new impulse response has received a full
 * history of input. Keep one old filter at most during a knob gesture. */
export function crossover(ctx, input, initial) {
  const output = ctx.createGain();
  const offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
  let current, previous, until = 0, timer, frequency = initial;
  function disconnect(section) {
    if (!section) return;
    input.disconnect(section.conv);
    section.conv.disconnect();
    section.gain.disconnect();
  }
  // A suspended context (or a delayed render callback) can make wall
  // time run ahead of the fade. Check audio time before retiring a path.
  function afterFade(callback) {
    const ms = Math.ceil((until - ctx.currentTime) * 1000);
    if (ms <= 0) callback();
    else if (ctx.state !== 'closed') {
      timer = setTimeout(() => afterFade(callback), ctx.state === 'running' ? ms + 1 : 250);
    }
  }
  function replace() {
    const now = ctx.currentTime;
    clearTimeout(timer);
    if (!offline && now < until) {
      afterFade(replace);
      return;
    }
    disconnect(previous);
    previous = current;
    const conv = ctx.createConvolver(), gain = ctx.createGain();
    const kernel = crossoverKernel(ctx.sampleRate, frequency);
    const buffer = ctx.createBuffer(1, kernel.length, ctx.sampleRate);
    buffer.getChannelData(0).set(kernel);
    conv.normalize = false;
    conv.buffer = buffer;
    input.connect(conv).connect(gain).connect(output);
    if (previous && now > 0) {
      const start = now + kernel.length / ctx.sampleRate;
      until = start + 0.005;
      previous.gain.gain.setValueAtTime(1, start);
      previous.gain.gain.linearRampToValueAtTime(0, until);
      gain.gain.setValueAtTime(0, now);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(1, until);
      if (!offline) afterFade(() => { disconnect(previous); previous = null; });
    } else {
      disconnect(previous);
      previous = null;
    }
    current = { conv, gain };
  }
  replace();
  return {
    output,
    tune(hz) {
      if (frequency === hz) return;
      frequency = hz;
      replace();
    },
    dispose() { clearTimeout(timer); disconnect(previous); disconnect(current); previous = current = null; output.disconnect(); },
  };
}
