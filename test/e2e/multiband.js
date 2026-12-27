// A neutral multiband insert should null against its dry reference at
// every blend. Check the actual three compressor outputs, including latency.
(async () => {
  const { Store } = await import('./src/state.js');
  const { crossoverKernel } = await import('./src/audio/crossover.js');
  const { renderSteps } = await import('./src/audio/render.js');
  const { defaultEffectParams } = await import('./src/audio/effects.js');
  const { valueToNorm } = await import('./src/automation.js');
  const log = [];
  const check = (name, pass, extra) => log.push((pass ? 'ok ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(extra)));
  function fixture(rate, params, wet = 1, signal) {
    const store = new Store(), p = store.project;
    p.bpm = 120;
    p.mode = 'song';
    const input = new AudioBuffer({ length: rate * 2, numberOfChannels: 2, sampleRate: rate });
    for (let ch = 0; ch < 2; ch++) {
      const data = input.getChannelData(ch);
      for (let i = 0; i < rate; i++) {
        const t = i / rate;
        data[i] = signal ? signal(t) : i === 0 || i === rate - 1 ? (ch ? -0.08 : 0.1)
          : 0.06 * Math.sin(2 * Math.PI * t * (180 + ch * 12 + rate * 0.2 * t)) + 0.028 * Math.sin(2 * Math.PI * t * (ch ? 3100 : 240));
      }
    }
    const sampleId = store.addSample('Reference', new ArrayBuffer(1), input);
    store.addClip({ type: 'audio', sampleId, track: 0, start: 0, len: 16 });
    p.playlist.tracks[0].mixer = 1;
    p.mixer[1].fx[0] = {
      type: 'multiband', on: true, wet,
      params: { ...defaultEffectParams('multiband'), threshold: 0, ratio: 1, ...params },
    };
    return { store, input };
  }
  const render = (store, sampleRate) => renderSteps(store, 8, {
    sampleRate, tail: 0, limiter: false, configure: (engine) => engine.bypassLimiter(),
  });
  function difference(pcm, input) {
    let error = 0, at = -1;
    for (let c = 0; c < 2; c++) {
      const a = pcm.getChannelData(c), b = input.getChannelData(c);
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs(a[i] - b[i]);
        if (!Number.isFinite(delta)) return { error: Infinity, at: i };
        if (delta > error) { error = delta; at = i; }
      }
    }
    return { error, at };
  }
  for (const [rate, mix, wet] of [[8000, 1, 1], [22050, 0.5, 0.55], [44100, 1, 1], [48000, 0.4, 1], [96000, 1, 0.5]]) {
    const { store, input } = fixture(rate, { mix, lowX: 800, highX: 1250 }, wet);
    const pcm = await render(store, rate);
    const result = difference(pcm, input);
    check('neutral settings preserve both channels, edges and timing at ' + rate + ' Hz',
      pcm.length === rate && result.error < 0.0001, result);
  }
  const rate = 48000;
  {
    const { store, input } = fixture(rate, { mix: 0.7 }, 0.75);
    for (const [key, values] of [['lowX', [60, 1000, 140]], ['highX', [6400, 1000, 11000]]]) {
      const target = { kind: 'fx', track: 1, slot: 0, key };
      const a = store.addAutomation({ name: key, target, len: 8, value: 0 });
      a.points = values.map((v, i) => ({ x: i * 4, y: valueToNorm(store, target, v) }));
      store.addClip({ type: 'auto', autoId: a.id, start: 0, track: key === 'lowX' ? 1 : 2, len: 8 });
    }
    const pcm = await render(store, rate);
    const result = difference(pcm, input);
    check('a moving crossover with a parallel dry branch still reconstructs the source', result.error < 0.0002, result);
  }
  const tones = [50, 800, 8000];
  const spectrum = (t) => tones.reduce((v, f) => v + 0.025 * Math.sin(2 * Math.PI * f * t), 0);
  const { store } = fixture(rate, { low: 6, mid: -6, high: 3 }, 1, spectrum);
  async function measure(params) {
    Object.assign(store.project.mixer[1].fx[0].params, params);
    const pcm = (await render(store, rate)).getChannelData(0);
    return tones.map((hz) => {
      let sum = 0;
      for (let i = rate / 4; i < rate * 3 / 4; i++) sum += Math.sin(2 * Math.PI * hz * i / rate) * pcm[i];
      return 20 * Math.log10(sum * 4 / rate / 0.025);
    });
  }
  const levels = await measure({});
  check('each makeup control targets its own band', levels.every((v, i) => Math.abs(v - [6, -6, 3][i]) < 1.6), levels);
  const split = await measure({ low: 0, mid: 0, high: 0, highLinked: false, highThreshold: -55, highRatio: 12, highKnee: 0 });
  // The passbands overlap. Check the uncompressed sum at 800 Hz
  // against the upper crossover's response, including the small
  // contribution that returns from the heavily compressed high band.
  const taps = crossoverKernel(rate, 3000);
  const pass = taps.reduce((n, v, i) => n + v * Math.cos((i - (taps.length >> 1)) * 2 * Math.PI * tones[1] / rate), 0);
  const predicted = 20 * Math.log10(pass + (1 - pass) * 10 ** (split[2] / 20));
  check('hard-knee compression reduces just the highs with the expected overlap',
    Math.abs(split[0]) < 0.01 && Math.abs(split[1] - predicted) < 0.025 && split[2] < -15, { split, predicted });
  const mute = await measure({ midMode: 'mute', highMode: 'bypass', high: -9 });
  check('mute removes the middle, bypass leaves the highs at unity', Math.abs(mute[0]) < 1 && mute[1] < -20 && Math.abs(mute[2]) < 0.4, mute);
  const bypass = fixture(rate, {
    lowMode: 'bypass', midMode: 'bypass', highMode: 'bypass', low: -6, mid: 8, high: 3,
    threshold: -60, ratio: 20, knee: 18, mix: 0.8,
  }, 0.75);
  const clean = difference(await render(bypass.store, rate), bypass.input);
  check('bypassed bands skip compression and makeup without losing a sample', clean.error < 0.0001, clean);
  return log.join('\n');
})()
