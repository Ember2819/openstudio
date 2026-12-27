// Measure the delay before the master limiter. A limiter masks runaway
// feedback and a single-echo check misses a timing error on the loop.
(async () => {
  const { createEffect } = await import('./src/audio/effects.js');
  const { latencyProfile } = await import('./src/audio/latency.js');
  const log = [];
  const check = (name, ok, extra) => log.push((ok ? 'ok ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(extra)));
  const peak = (s) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const sum = (s) => s.reduce((n, x) => n + x, 0);
  const rate = 48000;
  async function bounce(params, sr = rate, seconds = 0.4, impulses = [0], schedule) {
    const ctx = new OfflineAudioContext(2, Math.round(seconds * sr), sr);
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(2, ctx.length, sr);
    for (const t of impulses) src.buffer.getChannelData(0)[Math.round(t * sr)] = 1;
    const fx = createEffect(ctx, 'delay', { time: 20, mix: 1, feedback: 0.8, tone: 8000, ...params });
    fx.calibrate((await latencyProfile(sr)).feedback, 120);
    src.connect(fx.input);
    fx.output.connect(ctx.destination);
    schedule?.(fx, ctx);
    src.start();
    const result = await ctx.startRendering();
    fx.dispose();
    return [0, 1].map((c) => result.getChannelData(c));
  }
  const near = (v, expected) => Math.abs(v - expected) < 0.001;
  for (const sr of [22050, 44100, 48000, 96000]) {
    // The short windows allow normal filter phase shift but reject even
    // one extra 128-frame render quantum anywhere in the first five taps.
    const taps = (s) => [1, 2, 3, 4, 5].map((k) => {
      const i = Math.round(sr * k / 50);
      return sum(s.subarray(i - 20, i + 84));
    });
    const [l, r] = await bounce({ mode: 'stereo' }, sr);
    check('stereo preserves hard pan and keeps repeat time at ' + sr + ' Hz',
      !peak(r) && taps(l).every((v, i) => near(v, 0.8 ** i)), taps(l));
    const sides = (await bounce({ mode: 'ping-pong' }, sr)).map(taps);
    check('ping-pong alternates and attenuates every pass at ' + sr + ' Hz',
      sides.every((side, c) => side.every((v, i) => near(v, c === i % 2 ? 0.5 * 0.8 ** i : 0))), sides);
  }
  const [l, r] = await bounce({ mode: 'mono', feedback: 0 });
  check('mono centres a hard-panned input at half amplitude per side', near(sum(l), 0.5) && near(sum(r), 0.5));
  const [first, other] = await bounce({ mode: 'ping-pong', feedback: 0 });
  check('zero feedback gives only one ping-pong echo', near(sum(first), 0.5) && peak(first.subarray(2000)) < 1e-6 && !peak(other));
  for (const mode of ['stereo', 'mono', 'ping-pong']) for (const tone of [400, 5000, 14000]) {
    const signal = await bounce({ feedback: 0.95, mode, tone }, rate, 3);
    const early = Math.max(...signal.map(peak));
    const late = Math.max(...signal.map((s) => peak(s.subarray(2.5 * rate))));
    check(mode + ' maximum feedback decays at ' + tone + ' Hz', early > 0 && early <= 1 && late < early * 0.004, { early, late });
  }
  const at = (s, when) => {
    const i = Math.round(when * rate);
    return sum(s.subarray(i - 6, i + 84));
  };
  for (const [sync, seconds] of [['1/8', 0.25], ['1/8 dotted', 0.375], ['1/4 triplet', 1 / 3], ['1/1', 2]]) {
    const [signal] = await bounce({ sync, feedback: 0 }, rate, seconds + 0.1);
    check(sync + ' uses project tempo instead of the time knob', near(at(signal, seconds), 1), at(signal, seconds));
  }
  const [tempo] = await bounce({ sync: '1/8', feedback: 0 }, rate, 2, [0, 1], (fx) => {
    fx.onStep(0, 0, 0.125);
    fx.onStep(5, 0.625, 0.25);
  });
  check('tempo automation retimes later taps without moving earlier ones',
    near(at(tempo, 0.25), 1) && near(at(tempo, 1.5), 1) && !peak(tempo.subarray(rate, rate * 1.4)));
  const [manual] = await bounce({ sync: '1/8', feedback: 0, time: 80 }, rate, 1, [0, 0.6], (fx) => {
    fx.onStep(4, 0.5, 0.2);
    fx.set('sync', 'free');
  });
  check('returning to milliseconds cancels pending tempo events', near(at(manual, 0.08), 1) && near(at(manual, 0.68), 1));
  const [slow] = await bounce({ feedback: 0 }, rate, 2.5, [0], (fx) => {
    fx.set('sync', '1/4');
    fx.calibrate(0, 30);
  });
  check('longer divisions work below the automation tempo range', near(at(slow, 2), 1));
  // Two separate clips through the real song clock, with a tempo
  // change in between. This also exercises the offline render batches.
  const { Store } = await import('./src/state.js');
  const { renderSteps } = await import('./src/audio/render.js');
  const { defaultEffectParams } = await import('./src/audio/effects.js');
  const s = new Store(), project = s.project;
  project.mode = 'song';
  project.bpm = 120;
  const sample = new AudioBuffer({ length: 2048, sampleRate: rate });
  sample.getChannelData(0)[0] = 0.2;
  const sampleId = s.addSample('Impulse', new ArrayBuffer(1), sample);
  project.playlist.tracks[0].mixer = 1;
  for (const start of [0, 7]) s.addClip({ type: 'audio', track: 0, start, len: 1, sampleId });
  const lane = s.addAutomation({ name: '60 BPM', target: { kind: 'tempo' }, len: 8, value: 0.1 });
  s.addClip({ type: 'auto', autoId: lane.id, track: 1, start: 5, len: 8 });
  project.mixer[1].fx[0] = { type: 'delay', on: true,
    params: { ...defaultEffectParams('delay'), sync: '1/8', feedback: 0, mix: 1, tone: 8000 } };
  const raw = (await renderSteps(s, 12, { sampleRate: rate, tail: 0, configure: (e) => e.bypassLimiter() })).getChannelData(0);
  const levels = [0.25, 1.375, 1.625].map((t) => at(raw, t));
  check('offline song and insert clock follow the same tempo lane', near(levels[0], 0.2) && near(levels[1], 0) && near(levels[2], 0.2), levels);
  return log.join('\n');
})()
