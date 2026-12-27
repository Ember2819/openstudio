// Exercise every shipped patch with the actual graph, including the
// dynamically loaded pitch / dynamics processors and key inputs.
(async () => {
  const { effectPresetsFor } = await import('./src/effectpresets.js');
  const { createEffect, pendingEffectWorklets } = await import('./src/audio/effects.js');
  const { effectLatency, latencyProfile } = await import('./src/audio/latency.js');
  const rate = 44100, profile = await latencyProfile(rate);
  const programs = effectPresetsFor({});
  const log = [], totals = new Map();
  for (let i = 0; i < programs.length; i += 8) {
    const group = programs.slice(i, i + 8);
    const ctx = new OfflineAudioContext(2 * group.length, rate * 1.5, rate);
    const out = ctx.createChannelMerger(2 * group.length);
    const input = ctx.createBufferSource();
    input.buffer = ctx.createBuffer(2, ctx.length, rate);
    for (let c = 0; c < 2; c++) {
      const pcm = input.buffer.getChannelData(c);
      for (let j = 0; j < rate * 0.65; j++) {
        const t = j / rate;
        pcm[j] = 0.08 * Math.sin(2 * Math.PI * (220 + 2 * c) * t) + 0.06 * Math.sin(2 * Math.PI * (38 + 11500 * t) * t);
      }
    }
    const effects = group.map(({ type, params }, k) => {
      const fx = createEffect(ctx, type, params, 'probe', effectLatency(type, profile));
      fx.calibrate?.(profile.feedback, 120);
      input.connect(fx.input);
      if (fx.key) input.connect(fx.key);
      const split = ctx.createChannelSplitter(2);
      fx.output.connect(split);
      for (let c = 0; c < 2; c++) split.connect(out, c, 2 * k + c);
      return fx;
    });
    await pendingEffectWorklets(ctx);
    out.connect(ctx.destination);
    input.start();
    for (const fx of effects) for (let j = 0; j < 12; j++) fx.onStep?.(j, j / 8, 0.125);
    const result = await ctx.startRendering();
    group.forEach(({ type, name }, k) => {
      const peaks = [0, 1].map((c) => result.getChannelData(2 * k + c).reduce((m, x) => Math.max(m, Math.abs(x)), 0));
      if (!peaks.every((v) => v > 1e-5 && v < 4)) log.push('FAIL ' + type + ' · ' + name + ' · ' + peaks.join(', '));
      else totals.set(type, (totals.get(type) ?? 0) + 1);
      effects[k].dispose();
    });
  }
  for (const [type, n] of totals) log.push('ok ' + type + ' · ' + n + ' presets produced finite stereo audio');
  return log.join('\n');
})()
