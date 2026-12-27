// The new transfer graph is an amplitude prediction for steady inputs.
// Compare it directly with native Web Audio, including the oversampling filter.
(async () => {
  const { createEffect } = await import('./src/audio/effects.js');
  const { transferCurve } = await import('./src/audio/compression.js');
  const { dynamicsMeter } = await import('./src/ui/dynamicsmeter.js');
  const log = [];
  const check = (name, pass, extra) => log.push((pass ? 'ok ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(extra)));
  const rate = 48000;
  const levels = [-36, -30, -24, -21, -19, -15, -10, -9, -6, -3, 0, 3];
  for (const [type, params] of [
    ['compressor', { gain: 2.5, threshold: -21, knee: 8, ratio: 3 }],
    ['compressor', { gain: 0, threshold: -10, knee: 0, ratio: 6 }],
    ['compressor', { gain: 0, threshold: -6, knee: 20, ratio: 1 }],
    ['limiter', { ceiling: -1.5, gain: 6, softness: 0.1 }],
    ['limiter', { ceiling: -5, gain: 3, softness: 0.65 }],
    ['limiter', { ceiling: -12, gain: 3, softness: 0 }],
  ]) {
    const ctx = new OfflineAudioContext(1, levels.length * rate, rate);
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, ctx.length, rate);
    levels.forEach((v, i) => src.buffer.getChannelData(0).fill(10 ** (v / 20), i * rate, (i + 1) * rate));
    const fx = createEffect(ctx, type, params);
    src.connect(fx.input);
    fx.output.connect(ctx.destination);
    src.start();
    const pcm = (await ctx.startRendering()).getChannelData(0);
    const curve = transferCurve(type, fx.params);
    const errors = levels.map((v, i) => Math.abs(20 * Math.log10(pcm[(i + 1) * rate - 100]) - curve(v)));
    check(type + ' curve predicts twelve rendered levels for ' + JSON.stringify(params), Math.max(...errors) < 0.04, errors);
  }

  const ctx = new OfflineAudioContext(2, rate * 2, rate);
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(2, ctx.length, rate);
  src.buffer.getChannelData(0).fill(-0.5);
  src.buffer.getChannelData(1).fill(0.5);
  const fx = createEffect(ctx, 'compressor', { gain: 0, ratio: 4, threshold: -24, knee: 0 });
  const meter = dynamicsMeter();
  src.connect(fx.input);
  fx.output.connect(ctx.destination);
  src.start();
  meter.read(fx, false);
  const pause = ctx.suspend(1.1);
  const result = ctx.startRendering();
  await pause;
  meter.read(fx, false);
  const sample = meter.history.at(-1);
  check('opposite polarities do not cancel on the stereo input and output meters',
    Math.abs(sample.input + 6.02) < 0.1 && Math.abs(sample.output + 19.5) < 0.2 && sample.reduction < -12, sample);
  meter.stop();
  await ctx.resume();
  const rendered = await result;
  check('disconnecting the meter keeps the main signal intact', Math.abs(rendered.getChannelData(1)[rate * 1.9] - 0.106) < 0.005);
  // One peak has reached the compressor output. The following, louder
  // one is still in the look-ahead buffer at this render quantum.
  const aligned = new OfflineAudioContext(2, rate, rate);
  const impulses = aligned.createBufferSource();
  impulses.buffer = aligned.createBuffer(2, rate, rate);
  const test = createEffect(aligned, 'compressor', { gain: 0, threshold: 0, knee: 0, ratio: 1 });
  impulses.connect(test.input);
  test.output.connect(aligned.destination);
  const boundary = 25600;
  const data = impulses.buffer.getChannelData(1);
  data[boundary - 450] = 0.25;
  data[boundary - 80] = 0.75;
  impulses.start();
  meter.read(test, false, 288);
  const observe = aligned.suspend((boundary + 0.5) / rate);
  const finished = aligned.startRendering();
  await observe;
  meter.read(test, false, 288);
  const point = meter.history.at(-1);
  check('the input trace matches the processed transient instead of the next peak', Math.abs(point.input + 12.04) < 0.1 && Math.abs(point.output - point.input) < 0.1, point);
  meter.stop();
  await aligned.resume();
  await finished;
  return log.join('\n');
})()
