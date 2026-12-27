import { TempoMap } from '../tempo.js';
import { renderSteps } from './render.js';

// Keep both renders on the same sample clock. Never boost a quiet mix
// for an A/B comparison. Lower the louder one to the quieter RMS instead.
export function compareGains(a, b) {
  if (!(a > 0.00001 && b > 0.00001)) return [1, 1];
  return [Math.min(1, b / a), Math.min(1, a / b)];
}

function softenLoop(buffer) {
  const edge = Math.min(Math.floor(buffer.length / 4), Math.ceil(buffer.sampleRate * 0.004));
  let power = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < edge; i++) {
      d[i] *= i / edge;
      d[d.length - i - 1] *= i / edge;
    }
    for (let i = 0; i < d.length; i++) power += d[i] * d[i];
  }
  if (!Number.isFinite(power)) throw new Error('The preview has invalid audio. Check the effects.');
  return Math.sqrt(power / (buffer.length * buffer.numberOfChannels));
}

/** The live master will supply the final safety limiter during audition.
 * Avoid processing the rendered mix through the master effects twice. */
export async function renderComparison(app, draft, signal, onProgress) {
  draft.verify();
  const { range, scope } = draft.report;
  const original = app.store.renderCopy({ mode: scope });
  const proposed = app.store.renderCopy({ mode: scope });
  proposed.project = draft.proposed;
  const rate = Math.min(48000, app.engine.ctx.sampleRate);
  const clock = new TempoMap(original);
  const from = range.start;
  const seconds = Math.min(30, clock.timeAt(range.end) - clock.timeAt(from));
  const to = Math.min(range.end, from + clock.stepsForDuration(from, seconds));
  const frameCount = Math.round(seconds * rate);
  if (frameCount < 128) throw new RangeError('Choose a longer passage for the preview.');
  const buffers = [];
  for (const store of [original, proposed]) {
    const buffer = await renderSteps(store, to, {
      from, tail: 0, limiter: false, sampleRate: rate, frameCount, until: seconds, signal,
      onProgress: (fraction) => onProgress((buffers.length + fraction) / 2),
    });
    signal.throwIfAborted();
    draft.verify();
    buffers.push(buffer);
  }
  const match = compareGains(...buffers.map(softenLoop));
  return { buffers, match, seconds, shortened: to < range.end - 1e-6 };
}

export function playComparison(engine, audio, choice, match) {
  const { ctx } = engine;
  const start = ctx.currentTime + 0.02;
  const players = audio.buffers.map((buffer) => {
    const source = ctx.createBufferSource(), level = ctx.createGain();
    level.gain.value = 0;
    source.buffer = buffer;
    source.loop = true;
    source.connect(level).connect(engine.track(0).gate);
    source.onended = () => { source.disconnect(); level.disconnect(); };
    return { source, level };
  });
  let playing = true;
  function select(index, matched) {
    const t = ctx.currentTime;
    players.forEach(({ level }, i) => {
      level.gain.setTargetAtTime(i === index ? (matched ? audio.match[i] : 1) : 0, t, 0.004);
    });
  }
  select(choice, match);
  for (const { source } of players) source.start(start);
  return {
    select,
    stop() {
      if (!playing) return;
      playing = false;
      select(-1, false);
      for (const { source } of players) source.stop(ctx.currentTime + 0.025);
    },
  };
}
