import { crossoverFrames } from './crossover.js';

// Processing delay is measured in whole frames. Deliberate taps (a room's
// pre-delay, chorus, echoes, the moving heads of a shifter) stay in the sound.
export const defaultLatency = (rate) => ({ compressor: Math.floor(rate * 0.006), oversample: 0, feedback: 0, crossover: crossoverFrames(rate) });

export function effectLatency(type, profile) {
  switch (type) {
    case 'compressor': return profile.compressor;
    case 'multiband': return profile.compressor + (profile.crossover ?? 0);
    case 'distortion': return profile.oversample;
    case 'limiter': return profile.compressor + profile.oversample;
    default: return 0;
  }
}

// The Web Audio spec permits different upsampling filters. Measure local
// nodes once per rate instead of assuming a particular WebKit or OS build.
const profiles = new Map();
async function measure(rate) {
  const ctx = new OfflineAudioContext(3, Math.ceil(rate * 0.02) + 1024, rate);
  const source = ctx.createBufferSource();
  source.buffer = ctx.createBuffer(1, 512, rate);
  source.buffer.getChannelData(0)[256] = 0.25;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = compressor.knee.value = 0;
  compressor.ratio.value = 1;
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '4x';
  shaper.curve = new Float32Array([-1, 0, 1]);
  // Some engines insert a render quantum at the back edge of a
  // feedback loop. Measure the second echo separately from the first.
  const tap = 256;
  const echo = ctx.createDelay(0.1), feedback = ctx.createGain();
  echo.delayTime.value = tap / rate;
  feedback.gain.value = 0.5;
  source.connect(echo).connect(feedback).connect(echo);
  const merge = ctx.createChannelMerger(3);
  echo.connect(merge, 0, 2);
  source.connect(compressor).connect(merge, 0, 0);
  source.connect(shaper).connect(merge, 0, 1);
  merge.connect(ctx.destination);
  source.start();
  const out = await ctx.startRendering();
  const offset = (ch, fallback) => {
    const data = out.getChannelData(ch);
    let peak = 0;
    for (let i = 1; i < data.length; i++) if (Math.abs(data[i]) > Math.abs(data[peak])) peak = i;
    return peak >= 256 ? peak - 256 : fallback;
  };
  echo.disconnect();
  feedback.disconnect();
  const repeats = out.getChannelData(2);
  const expected = 256 + 2 * tap;
  const second = repeats.findIndex((v, i) => i >= expected - 1 && v > 0.06);
  const extra = Math.max(0, second - expected);
  return { compressor: offset(0, defaultLatency(rate).compressor), oversample: offset(1, 0), feedback: extra, crossover: crossoverFrames(rate) };
}

export function latencyProfile(rate) {
  if (!profiles.has(rate)) {
    if (profiles.size >= 12) profiles.delete(profiles.keys().next().value);
    profiles.set(rate, measure(rate).catch(() => defaultLatency(rate)));
  }
  return profiles.get(rate);
}

/**
 * Find the latest input reaching each summing junction. A sidechain key
 * only needs to catch up to the entrance of its particular effect, after
 * any preceding processing. Every other path waits for the difference.
 * The send graph and the accepted keys from mixerRouting are acyclic.
 */
export function mixerLatency(mixer, keys, profile, tracks = null, warmup = 0, limiter = true) {
  const paths = mixer.map(() => ({ start: 0, end: 0, slots: [], inputs: [] }));
  mixer.forEach((m, from) => {
    if (tracks && !tracks.has(from)) return;
    const path = paths[from];
    let delay = 0;
    m.fx.forEach((fx, k) => {
      if (!fx?.on || m.bypass) return;
      const source = keys.get(from + ':' + k);
      if (source && (!tracks || tracks.has(source))) path.inputs.push({ source, offset: delay });
      const frames = effectLatency(fx.type, profile);
      // Give freshly constructed dynamics nodes silence before the first
      // transient. Parallel paths and later slots share that lead-in.
      if (warmup && ['compressor', 'multiband', 'limiter'].includes(fx.type)) path.start = Math.max(path.start, warmup - delay);
      path.slots[k] = { offset: delay, frames };
      delay += frames;
    });
    if (from === 0 && limiter) path.start = Math.max(path.start, warmup - delay);
    path.end = delay;
    if (from && m.master !== false) paths[0].inputs.push({ source: from, offset: 0 });
    for (const key of Object.keys(m.sends)) paths[key].inputs.push({ source: from, offset: 0 });
  });
  const done = new Set();
  function visit(i) {
    const path = paths[i];
    if (done.has(i)) return path.end;
    done.add(i);
    for (const { source, offset } of path.inputs) path.start = Math.max(path.start, visit(source) - offset);
    path.end += path.start;
    return path.end;
  }
  for (let i = 0; i < paths.length; i++) visit(i);
  return paths;
}

/** Insert an integer-frame delay only on paths that need it. Connecting
 * the same path again (e.g. after a pan edit) retains its buffered audio. */
export function alignLink(ctx, link, from, to, frames) {
  const n = Math.max(0, frames);
  if (link && link.from === from && link.to === to && link.frames === n) return link;
  if (link) {
    try { link.from.disconnect(link.delay ?? link.to); } catch { /* already detached */ }
    link.delay?.disconnect();
  }
  if (!from || !to) return null;
  let delay = null;
  if (n) {
    const span = n / ctx.sampleRate;
    delay = ctx.createDelay(span + 0.01);
    delay.delayTime.value = span;
    from.connect(delay).connect(to);
  } else from.connect(to);
  return { from, to, frames: n, delay };
}
