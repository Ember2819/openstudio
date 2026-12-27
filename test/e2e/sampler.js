// Measure source positions and envelope levels directly in WebKit.
(async () => {
  const { playSample, defaultParams } = await import('./src/audio/instruments.js');
  const rate = 24000;
  const log = [];
  const check = (what, result, detail) => log.push((result ? 'ok ' : 'FAIL ') + what + (result ? '' : ' ' + JSON.stringify(detail)));
  const sample = new AudioBuffer({ numberOfChannels: 1, length: rate * 4, sampleRate: rate });
  const data = sample.getChannelData(0);
  data.fill(1);
  data.fill(-1, rate, 2 * rate);
  async function render(params, pitch = 60, slices = null, dur = 1) {
    const ctx = new OfflineAudioContext(1, rate * 2, rate);
    const v = playSample(ctx, ctx.destination, sample, pitch, 0, dur, 1, 0, { ...defaultParams('sampler'), ...params }, 60, slices);
    if (!v) return null;
    const out = (await ctx.startRendering()).getChannelData(0);
    const last = out.findLastIndex((x) => Math.abs(x) > 1e-7) + 1;
    return { at: (s) => out[Math.round(s * rate)], last, peak: out.reduce((m, x) => Math.max(m, Math.abs(x)), 0), end: v.end };
  }
  for (const pitch of [48, 60, 72]) {
    const r = await render({ start: 0.2, end: 0.20025 }, pitch);
    const frames = 24 * 2 ** ((60 - pitch) / 12);
    check('a 24-frame trim respects the source duration at pitch ' + pitch, r.peak > 0 && Math.abs(r.last - frames) <= 1, r);
  }
  check('an inverted trim never plays adjacent audio', !(await render({ start: 0.2, end: 0.1 })));
  const slice = await render({}, 60.75, [0, 0.25, 0.5]);
  check('fractional pitch chooses a whole slice key and keeps its fine tuning', slice.at(0.6) < -0.99 &&
    Math.abs(slice.last - rate * 2 ** (0.25 / 12)) <= 2, slice);
  const trim = { start: 0.1, end: 0.12, attack: 0.4 };
  const r = await render(trim);
  check('a slow attack does not jump to full level at the end of a trim', r.peak < 0.21 && r.at(0.04) > 0.09 && !r.at(0.081), r);
  const gated = await render({ ...trim, gate: true }, 60, null, 0.05);
  check('releasing during attack keeps the audible rise and still fades before the trim',
    gated.at(0.04) > 0.09 && gated.at(0.06) < gated.at(0.05) && gated.at(0.06) > 0.05 && !gated.at(0.081), gated);
  const late = await render({ ...trim, gate: true }, 60, null, 1.5);
  check('a long gate cannot extend a short sample voice', late.end < 0.14 && late.last === r.last, late);
  const loop = await render({ loop: true, loopStart: 0.25, loopEnd: 0.5 }, 60, null, 0.12);
  check('looped samples release even when Gate is off', loop.at(0.08) > 0.9 && loop.last < 0.3 * rate, loop);
  return log.join('\n');
})()
