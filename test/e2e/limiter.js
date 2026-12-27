// Exercise the actual master graph as well as the insert. A compressor
// alone lets very short impulses and the leading edge of a burst through.
(async () => {
  const { Store } = await import('./src/state.js');
  const { Engine } = await import('./src/audio/engine.js');
  const { createEffect, sampleCeiling } = await import('./src/audio/effects.js');
  const log = [];
  const check = (name, pass, extra) => log.push((pass ? 'ok ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(extra)));
  const peak = (samples) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  async function transients(rate, type, level) {
    const ctx = new OfflineAudioContext(2, rate * 3, rate);
    const source = ctx.createBufferSource();
    source.buffer = ctx.createBuffer(2, ctx.length, rate);
    for (let c = 0; c < 2; c++) {
      const x = source.buffer.getChannelData(c), sign = c ? 1 : -1;
      x[rate] = sign;
      x.fill(sign, rate * 1.5, rate * 1.5 + 11);
      for (let i = 0; i < rate / 3; i++) x[i + rate * 2] = (i % 8 < 4 ? 1 : -1) * sign;
    }
    const amp = ctx.createGain();
    amp.gain.value = 12;
    source.connect(amp);
    let engine;
    if (type === 'insert') {
      const fx = createEffect(ctx, 'limiter', { gain: 9, ceiling: 0 });
      fx.set('ceiling', level);
      amp.connect(fx.input);
      fx.output.connect(ctx.destination);
    } else {
      engine = new Engine(new Store(), ctx);
      amp.connect(engine.tracks[0].gate);
      await engine.ready;
      engine.bypassLimiter();
      if (type !== 'bypass') engine.bypassLimiter(false);
    }
    source.start();
    const out = await ctx.startRendering();
    engine?.dispose();
    return [0, 1].flatMap((c) => {
      const pcm = out.getChannelData(c);
      return [peak(pcm.subarray(rate, rate * 1.5)), peak(pcm.subarray(rate * 1.5, rate * 2)), peak(pcm.subarray(rate * 2))];
    });
  }
  for (const rate of [8000, 22050, 44100, 48000, 96000]) {
    for (const [type, db] of [['master', -2], ['insert', -6]]) {
      const peaks = await transients(rate, type, db);
      const limit = 10 ** (db / 20);
      check(type + ' ceiling catches both polarities of impulse, burst and square wave at ' + rate + ' Hz',
        peaks.every((v) => v > 0.1 && v <= limit + 1e-6), peaks);
    }
  }
  const bypassed = await transients(48000, 'bypass');
  check('bypass preserves the original unclipped peaks', bypassed.every((v) => v === 12), bypassed);
  const ctx = new OfflineAudioContext(2, 8192, 48000);
  const source = ctx.createBufferSource();
  source.buffer = ctx.createBuffer(2, ctx.length, ctx.sampleRate);
  const values = source.buffer.getChannelData(0);
  for (let i = 0; i < values.length; i++) values[i] = i / 8192 - 0.5;
  const limit = sampleCeiling(ctx, -6);
  source.connect(limit.input);
  limit.output.connect(ctx.destination);
  source.start();
  const pcm = await ctx.startRendering();
  const error = peak(pcm.getChannelData(0).map((v, i) => v - values[i]));
  check('quiet samples remain linear without extra latency, DC or crosstalk', error < 2e-7 && peak(pcm.getChannelData(1)) === 0, error);
  return log.join('\n');
})()
