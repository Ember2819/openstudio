// Render a unit impulse through the real filters. Compare selected Fourier
// coefficients with what the parametric EQ displays, including shelves.
(async () => {
  const { createEffect } = await import('./src/audio/effects.js');
  const { upgradeEq } = await import('./src/audio/equalizer.js');
  const log = [];
  const check = (name, condition, detail = '') => log.push((condition ? 'ok ' : 'FAIL ') + name + (condition ? '' : ' ' + detail));
  const peak = (samples) => samples.reduce((v, n) => Math.max(v, Math.abs(n)), 0);
  function magnitude(data, hz, rate) {
    let re = 0, im = 0;
    for (let i = 0; i < data.length; i++) {
      const phase = Math.PI * 2 * hz / rate * i;
      re += data[i] * Math.cos(phase);
      im += data[i] * Math.sin(phase);
    }
    return Math.hypot(re, im);
  }
  async function render(params, sampleRate = 44100, change, native) {
    const ctx = new OfflineAudioContext(1, 16384, sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = ctx.createBuffer(1, ctx.length, sampleRate);
    source.buffer.getChannelData(0)[0] = 1;
    let fx;
    if (native) {
      const filter = ctx.createBiquadFilter();
      filter.type = native.type;
      filter.frequency.value = native.freq;
      filter.gain.value = native.gain;
      filter.Q.value = native.q;
      source.connect(filter).connect(ctx.destination);
    } else {
      fx = createEffect(ctx, 'peq', params);
      source.connect(fx.input);
      fx.output.connect(ctx.destination);
      if (change) change(fx);
    }
    source.start();
    const pcm = (await ctx.startRendering()).getChannelData(0);
    const freqs = new Float32Array([60, 180, 320, 500, 760, 999, 1000, 1250, 2200, 4000, 7000, 9500]);
    let error = 0;
    if (fx) {
      const db = fx.response(freqs);
      for (let i = 0; i < freqs.length; i++) {
        const actual = magnitude(pcm, freqs[i], sampleRate);
        const expected = 10 ** (db[i] / 20);
        error = Math.max(error, Math.abs(expected - actual) / Math.max(1, expected));
      }
      fx.dispose();
    }
    return { pcm, error };
  }
  const flat = await render({});
  check('a new EQ is flat at unity', Math.abs(flat.pcm[0] - 1) < 1e-6 && peak(flat.pcm.subarray(1)) < 1e-6);
  for (const rate of [22050, 44100, 48000, 96000]) {
    const { pcm, error } = await render({
      type1: 'highpass', slope1: '36 dB/oct', f1: 220, q1: 0.7,
      type2: 'lowshelf', f2: 730, g2: -8, q2: 1.6,
      type3: 'peaking', f3: 2200, g3: -5, q3: 1.9,
      type4: 'notch', f4: 1000, q4: 1,
      type5: 'bandpass', f5: 600, q5: 0.35,
      type6: 'highshelf', f6: 3400, g6: 7, q6: 0.4,
      type7: 'lowpass', slope7: '24 dB/oct', f7: 9000, q7: Math.SQRT1_2, out: 3,
    }, rate);
    check('seven-band response matches rendered PCM at ' + rate + ' Hz', Number.isFinite(peak(pcm)) && error < 0.0015, error);
  }
  for (const type of ['highshelf', 'lowshelf']) {
    for (const gain of [-12, 9]) {
      const reference = await render({}, 48000, null, { type, freq: 1000, gain, q: 3 });
      const classic = { f2: 1000, f6: 1000, q2: 3, q6: 3, [type === 'lowshelf' ? 'g2' : 'g6']: gain };
      upgradeEq(classic);
      const { pcm } = await render({ ...classic, enabled1: false, enabled7: false }, 48000);
      const diff = peak(pcm.map((v, i) => v - reference.pcm[i]));
      check('legacy ' + type + ' keeps its waveform at ' + gain + ' dB', diff < 0.0001, diff);
      const wide = await render({ type1: type, f1: 1000, q1: 0.35, g1: gain }, 48000);
      const tight = await render({ type1: type, f1: 1000, q1: 1.4, g1: gain }, 48000);
      const delta = peak(wide.pcm.map((v, i) => v - tight.pcm[i]));
      check(type + ' width changes the sound and the plotted response at ' + gain + ' dB',
        delta > 0.002 && Math.max(wide.error, tight.error) < 0.0005, [delta, wide.error, tight.error]);
    }
  }
  const poles = [];
  for (const slope of [12, 24, 36, 48]) {
    const { pcm, error } = await render({ type4: 'lowpass', slope4: slope + ' dB/oct', q4: Math.SQRT1_2, f4: 1000 });
    const half = magnitude(pcm, 1000, 44100);
    poles.push(magnitude(pcm, 2000, 44100));
    check(slope + ' dB/oct cut is −3 dB at its corner', Math.abs(half - Math.SQRT1_2) < 0.0005 && error < 0.001, [half, error]);
  }
  check('each successive cut order attenuates an octave above the corner', poles.every((v, i) => !i || v < poles[i - 1] * 0.28), poles);
  const switched = await render({ g1: 14 }, 44100, (fx) => {
    fx.set('type1', 'bandpass');
    fx.set('type1', 'lowpass');
    fx.set('slope1', '48 dB/oct');
    fx.set('enabled1', false);
    fx.set('out', -6);
  });
  check('bypass disconnects old filters without duplicating the input', Math.abs(switched.pcm[0] - 10 ** (-6 / 20)) < 1e-5 &&
    peak(switched.pcm.subarray(1)) < 1e-6 && switched.error < 1e-5);
  for (const type of ['highpass', 'lowpass']) {
    const ref = await render({}, 44100, null, { type, freq: 1000, gain: 0, q: 6.5 });
    const old = { f1: 1000, f7: 1000, q1: 6.5, q7: 6.5 };
    upgradeEq(old);
    const { pcm } = await render({ ...old, enabled1: type === 'highpass', enabled7: type === 'lowpass' });
    const delta = peak(pcm.map((v, i) => v - ref.pcm[i]));
    check('old ' + type + ' resonance survives a project upgrade', delta < 1e-5, delta);
  }

  // Measure a real temporary solo and its release, with the main path
  // carrying an independent output gain and both test tones throughout.
  const rate = 48000, ctx = new OfflineAudioContext(1, rate, rate);
  const fx = createEffect(ctx, 'peq', { out: -6 });
  const original = JSON.stringify(fx.params);
  for (const hz of [200, 2000]) {
    const tone = ctx.createOscillator();
    tone.frequency.value = hz;
    tone.connect(fx.input);
    tone.start();
  }
  fx.output.connect(ctx.destination);
  fx.audition({ frequency: 2000, q: 2 });
  const release = ctx.suspend(0.5).then(() => { fx.audition(null); return ctx.resume(); });
  const sound = (await ctx.startRendering()).getChannelData(0);
  await release;
  const level = (hz, t) => magnitude(sound.subarray(t * rate, t * rate + 9600), hz, rate) / 4800;
  check('listen isolates a narrow input band', level(2000, 0.2) > 0.98 && level(200, 0.2) < 0.06);
  check('release restores both tones at the original output level', [200, 2000].every((hz) => Math.abs(level(hz, 0.7) - 10 ** (-6 / 20)) < 0.001) &&
    JSON.stringify(fx.params) === original);
  fx.dispose();
  return log.join('\n');
})()
