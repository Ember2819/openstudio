import { checkCancelled } from './encode.js';
import { playbackClips } from './crossfades.js';
import { latencyProfile, mixerLatency } from './latency.js';
import { renderPlan } from './render-plan.js';
import { Engine } from './engine.js';
import { scheduleStep } from './transport.js';
import { TempoMap } from '../tempo.js';

/**
 * Render `steps` steps of the project offline and resolve to an AudioBuffer.
 * Steps are scheduled just ahead of the render position (using OfflineAudioContext.suspend) — exactly like live
 * playback — so automation that changes effect or instrument parameters lands on the right step instead of
 * being applied all at once before rendering starts.
 * opts: { tail (seconds after the last step), sampleRate, from (first step to render, default 0), configure(engine),
 *         onProgress(fraction 0..1), signal (AbortSignal), channels (output channels, default 2),
 *         only (Set of clip ids: play just those clips), frameCount (exact duration including DSP latency),
 *         until (release notes and stop audio clips at this time in seconds, leaving effect tails) }
 * Progress is reported each time the render pauses to schedule more steps (OfflineAudioContext has no progress events).
 */
export async function renderSteps(store, steps, {
  tail = 3, sampleRate = 44100, from = 0, configure, onProgress, signal,
  channels = 2, only = null, frameCount, until, stemTracks = [], view = false, limiter = true,
} = {}) {
  if (![from, steps, sampleRate, tail].every(Number.isFinite) || from < 0 || steps <= from || sampleRate <= 0 || tail < 0) {
    throw new RangeError('Choose a valid render range with an end after its start.');
  }
  const cancelled = () => Object.assign(new Error('Render cancelled'), { name: 'AbortError' });
  if (signal?.aborted) throw cancelled();
  const tempo = new TempoMap(store);
  const t0 = tempo.timeAt(from);
  const at = (step) => tempo.timeAt(step) - t0;
  const frames = frameCount ?? Math.ceil((at(steps) + tail) * sampleRate);
  const plan = renderPlan(store, from, steps, only, tempo);
  plan.profile = await latencyProfile(sampleRate);
  if (signal?.aborted) throw cancelled();
  const warmup = Math.ceil(0.16 * sampleRate / 128) * 128;
  plan.timing = mixerLatency(store.project.mixer, plan.routing.keys, plan.profile, plan.tracks, warmup, limiter);
  const extra = Math.max(plan.timing[0].end, ...stemTracks.map((i) => plan.timing[i].end));
  const seconds = (frames + extra) / sampleRate;
  if (!Number.isSafeInteger(frames) || frames <= 0 || frames + extra > 0x7fffffff || !Number.isSafeInteger(Math.ceil(steps))) {
    throw new RangeError('The render is too long. Choose a shorter range.');
  }
  const ctx = new OfflineAudioContext(channels, frames + extra, sampleRate);
  const engine = new Engine(store, ctx, plan);
  let active = true;
  let rejectTask;
  const failed = new Promise((_, reject) => { rejectTask = reject; });
  const pending = new Map();
  function abandon(error) {
    if (!active) return;
    active = false;
    rejectTask(error);
    // OfflineAudioContext has no cancel method. A suspended graph can retain
    // the entire output and its sources indefinitely. Detach master and stem
    // taps immediately, then let the context drain silently in the background.
    engine.limiterOut.disconnect();
    for (const strip of engine.tracks) strip?.gate.disconnect();
    for (const v of engine.voices) {
      for (const node of v.nodes) {
        try { node.stop(ctx.currentTime); } catch { /* already stopped */ }
      }
    }
  }
  const abort = () => abandon(cancelled());
  try {
    if (!limiter) engine.bypassLimiter();
    configure?.(engine);
    if (signal?.aborted) throw cancelled();
    signal?.addEventListener('abort', abort, { once: true });
    await Promise.race([Promise.all([engine.ready, ...[...plan.samples].map((id) => engine.ensureSample(id))]), failed]);

    // Web Audio allows a single suspension per 128-frame render quantum. A
    // control change and a scheduling callback may share one. Queue only the
    // next few steps and propagate callback errors instead of hanging paused.
    function enqueue(when, fn) {
      if (!active || signal?.aborted) return;
      if (when >= seconds) return;
      const frame = Math.floor(when * sampleRate / 128) * 128;
      if (frame <= Math.round(ctx.currentTime * sampleRate)) { fn(); return; }
      if (pending.has(frame)) { pending.get(frame).push(fn); return; }
      pending.set(frame, [fn]);
      ctx.suspend((frame + 0.25) / sampleRate).then(() => {
        const jobs = pending.get(frame);
        pending.delete(frame);
        try {
          for (const job of jobs ?? []) {
            if (!active || signal?.aborted) break;
            job();
          }
        } catch (err) { abandon(err); }
        // Even a failed callback or a cancellation at a future suspension
        // must resume the context for it to reach the closed state.
        return ctx.resume();
      }).catch(abandon);
    }
    // WebKit initializes its compressor with gain reduction even at 1:1.
    // Settle it quickly during silence, then restore the requested release
    // before music or parameter automation can reach the processor.
    if (extra >= warmup) {
      const nodes = [engine.limiter];
      for (const { fx } of engine.fxInstances.values()) if (fx.dynamics) nodes.push(...fx.dynamics);
      const levels = nodes.map((c) => c.release.value);
      nodes.forEach((c) => { c.release.value = 0.005; });
      enqueue((warmup - 128) / sampleRate, () => nodes.forEach((c, i) => { c.release.value = levels[i]; }));
    }
    engine.atRenderTime = enqueue;
    const first = Math.floor(from);
    let next = first;
    const lengths = new Map();
    const joins = store.project.mode === 'song' ? playbackClips(store, only, tempo) : null;
    function schedule() {
      engine.pruneVoices();
      const limit = Math.min(next + 4, steps);
      for (; next < limit; next++) {
        const pos = Math.max(next, from);
        scheduleStep(store, engine, next, at(pos), tempo.stepDur(next), {
          first: next === first, carry: plan.carry, from: pos, to: steps, tempo, lengths, only, until, joins,
        });
      }
      if (next >= steps) engine.mono.flush(engine, Infinity); // include returns and swung hits in the tail
      if (next < steps) {
        const when = at(next);
        enqueue(when - 0.01, () => {
          onProgress?.(Math.min(0.99, when / seconds));
          if (!signal?.aborted) schedule();
        });
      }
    }
    onProgress?.(0);
    if (signal?.aborted) throw cancelled();
    schedule();
    const out = await Promise.race([ctx.startRendering(), failed]);
    onProgress?.(1);
    if (!extra) return out;
    // Each tap has its own path through the mixer. Trim that path only.
    // Encoders can read a bounded view into the multichannel render, while
    // clips need an AudioBuffer they can pass to a BufferSource later.
    const offsets = [engine.preMaster ? plan.timing[0].start : plan.timing[0].end,
      ...stemTracks.map((i) => plan.timing[i].end)];
    const getChannelData = (c) => {
      const start = offsets[Math.floor(c / 2)] ?? offsets[0];
      return out.getChannelData(c).subarray(start, start + frames);
    };
    if (view) return { numberOfChannels: channels, sampleRate, length: frames, duration: frames / sampleRate, getChannelData };
    const trimmed = new AudioBuffer({ numberOfChannels: channels, length: frames, sampleRate });
    for (let c = 0; c < channels; c++) trimmed.copyToChannel(getChannelData(c), c);
    return trimmed;
  } finally {
    active = false;
    signal?.removeEventListener('abort', abort);
    pending.clear();
    engine.atRenderTime = null;
    engine.dispose();
  }
}

// Each pass needs one stereo pair for the master. Keep the multichannel
// working buffer around 256 MiB when possible and respect Web Audio's 32-channel limit.
export function stemsPerPass(seconds, sampleRate = 44100) {
  const bytesPerPair = Math.ceil(seconds * sampleRate) * 2 * Float32Array.BYTES_PER_ELEMENT;
  return Math.max(1, Math.min(15, Math.floor(256 * 1024 * 1024 / bytesPerPair) - 1));
}

/**
 * Render the master and a stereo stem for each mixer track in `tracks` (post-fader, like FL Studio's "split mixer
 * tracks"): every strip is routed into its own channel pair of one multichannel render, up to 15 tracks per pass.
 * Without onStem, return stereo AudioBuffers. With onStem, pass a temporary stereo
 * view to the callback and release each multichannel buffer before the next pass.
 */
export async function renderStems(store, steps, tracks, opts = {}) {
  const tempo = new TempoMap(store);
  const duration = tempo.timeAt(steps) - tempo.timeAt(opts.from ?? 0) + (opts.tail ?? 3);
  const perPass = stemsPerPass(duration, opts.sampleRate);
  const batches = [];
  for (let i = 0; i < tracks.length; i += perPass) batches.push(tracks.slice(i, i + perPass));
  if (!batches.length) batches.push([]);
  const stems = new Map();
  let master = null;
  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    const n = 2 + batch.length * 2;
    const out = await renderSteps(store, steps, {
      ...opts,
      channels: n, stemTracks: batch, view: true,
      onProgress: opts.onProgress && ((f) => opts.onProgress((b + f) / batches.length)),
      configure: (engine) => {
        const ctx = engine.ctx;
        ctx.destination.channelCount = n;
        ctx.destination.channelCountMode = 'explicit';
        ctx.destination.channelInterpretation = 'discrete';
        const merge = ctx.createChannelMerger(n);
        merge.connect(ctx.destination);
        const pair = (node, k) => {
          const split = ctx.createChannelSplitter(2);
          node.connect(split);
          split.connect(merge, 0, k);
          split.connect(merge, 1, k + 1);
        };
        engine.limiterOut.disconnect();
        pair(engine.limiterOut, 0);
        batch.forEach((track, j) => pair(engine.track(track).gate, 2 + j * 2));
        opts.configure?.(engine);
      },
    });
    if (opts.onStem) {
      const send = async (track, k) => {
        checkCancelled(opts.signal);
        await opts.onStem(track, {
          numberOfChannels: 2, sampleRate: out.sampleRate, length: out.length, duration: out.duration,
          getChannelData: (c) => out.getChannelData(k + c),
        });
      };
      if (b === 0) await send(0, 0);
      for (let j = 0; j < batch.length; j++) await send(batch[j], 2 + j * 2);
      continue;
    }
    const take = (k) => {
      const buf = new AudioBuffer({ numberOfChannels: 2, length: out.length, sampleRate: out.sampleRate });
      buf.copyToChannel(out.getChannelData(k), 0);
      buf.copyToChannel(out.getChannelData(k + 1), 1);
      return buf;
    };
    if (!master) master = take(0);
    batch.forEach((track, j) => stems.set(track, take(2 + j * 2)));
  }
  return opts.onStem ? undefined : { master, stems };
}
