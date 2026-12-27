// Locate individual pulses in the real graph. Include a parallel dry
// path, a return and a different series chain on the master.
(async () => {
  const { Store } = await import('./src/state.js');
  const { renderSteps, renderStems } = await import('./src/audio/render.js');
  const { exportPlan, exportBuffer, renderOptions, renderExport } = await import('./src/audio/export.js');
  const { latencyProfile } = await import('./src/audio/latency.js');
  const { defaultEffectParams } = await import('./src/audio/effects.js');
  const log = [];
  const check = (label, value, details) => log.push((value ? 'ok ' : 'FAIL ') + label + (value ? '' : ' ' + JSON.stringify(details)));
  const effect = (type, values) => ({ type, params: { ...defaultEffectParams(type), ...values }, on: true });
  const compressor = () => effect('compressor', { ratio: 1, threshold: 0, gain: 0 });
  const fixture = (sampleRate) => {
    const s = new Store();
    const p = s.project;
    p.bpm = 120;
    p.mode = 'song';
    // Place the trim boundary inside the clip, separate from its end fade.
    const buf = new AudioBuffer({ length: 2 * sampleRate, sampleRate });
    const source = buf.getChannelData(0);
    for (const i of [0, Math.floor(sampleRate / 4), sampleRate - 1]) source[i] = 0.1;
    const id = s.addSample('Test', new ArrayBuffer(1), buf);
    s.addClip({ type: 'audio', track: 0, start: 0, len: 16, sampleId: id });
    p.playlist.tracks[0].mixer = 1;
    return s;
  };
  // Let a stereo source finish naturally, then leave silence in the
  // arrangement. An interior pulse alone cannot detect a discarded tail.
  for (const rate of [44100, 48000]) {
    for (const track of [0, 1]) {
      const s = new Store();
      s.project.bpm = 120;
      s.project.mode = 'song';
      const frames = Math.round(rate * 0.75);
      const buffer = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate });
      buffer.getChannelData(0).fill(0.1);
      buffer.getChannelData(1).fill(-0.06);
      const sampleId = s.addSample('Stereo', new ArrayBuffer(1), buffer);
      s.addClip({ type: 'audio', track: 0, start: 0, len: 8, sampleId });
      s.project.playlist.tracks[0].mixer = track;
      if (track) s.project.mixer[track].fx[0] = compressor();
      const plan = exportPlan(s, { scope: 'song', sampleRate: rate, tail: 0, limiter: true });
      const mix = await renderExport(s, plan);
      const left = mix.getChannelData(0), right = mix.getChannelData(1);
      const last = frames - Math.round(rate * 0.01); // just before the click guard
      check(`stereo clip finishes through ${track ? 'insert dynamics' : 'the master'} at ${rate} Hz`,
        Math.abs(left[last] - 0.1) < 0.002 && Math.abs(right[last] + 0.06) < 0.002 &&
        left[frames - 1] > 0 && right[frames - 1] < 0 && left[frames + 4] === 0 && right[frames + 4] === 0,
        [left[last], right[last], left[frames - 1], right[frames - 1]]);
    }
  }

  for (const rate of [8000, 22050, 32000, 44100, 48000, 88200, 96000]) {
    const profile = await latencyProfile(rate);
    const s = fixture(rate);
    const m = s.project.mixer;
    m[1].sends[3] = 0.8;
    m[3].fx[0] = compressor();
    m[3].sends[2] = 0.8;
    m[2].fx[1] = compressor();
    m[0].fx[4] = compressor();
    const plan = exportPlan(s, { range: { start: 0, end: 8 }, sampleRate: rate, tailMode: 'cut', limiter: true });
    const peaks = [];
    const positions = [0, Math.floor(rate / 4), rate - 1];
    let pass = true;
    await renderStems(s, 8, [1, 2, 3], {
      ...renderOptions(plan),
      async onStem(track, raw) {
        const stem = await exportBuffer(raw, plan, { master: track === 0 });
        const ch = stem.getChannelData(0);
        peaks.push([track, ...positions.map((i) => ch[i].toFixed(4))]);
        const expected = track ? 0.1 : 0.3;
        pass &&= positions.every((i) => Math.abs(ch[i] - expected) < 0.002) &&
          ch.every((v, i) => positions.includes(i) || Math.abs(v) < 0.002);
      },
    });
    check('dry signal, nested returns and master retain both boundaries at ' + rate + ' Hz', pass, { profile, peaks });
    const mix = await renderSteps(s, 8, { sampleRate: rate, tail: 0, configure: (e) => e.bypassMaster() });
    check('consolidating the selection removes only its insert delays at ' + rate + ' Hz',
      mix.length === rate && positions.every((i) => Math.abs(mix.getChannelData(0)[i] - 0.3) < 0.002));
  }
  {
    const s = fixture(48000);
    const m = s.project.mixer;
    m[1].fx[0] = effect('limiter');
    m[1].fx[1] = effect('distortion', { mix: 0 });
    m[1].fx[2] = effect('multiband', { mix: 0 });
    const raw = await renderSteps(s, 8, { sampleRate: 48000, tail: 0, configure: (e) => e.bypassLimiter() });
    const data = raw.getChannelData(0);
    const peak = data.reduce((j, x, i) => (i > 10000 && i < 14000 && Math.abs(x) > Math.abs(data[j]) ? i : j), 10000);
    check('an oversampled limiter and two internal dry paths stay aligned', peak === 12000 && data[peak] > 0.06, [peak, data[peak]]);
  }
  {
    const s = fixture(48000);
    const m = s.project.mixer;
    for (let i = 0; i < 8; i++) m[1].fx[i] = compressor();
    const a = s.addAutomation({ name: 'Cut', target: { kind: 'mixer', track: 1, param: 'vol' }, value: 0.8, len: 8 });
    a.points = [{ x: 0, y: 0.8, curve: 'hold' }, { x: 2.01, y: 0 }];
    s.addClip({ type: 'auto', autoId: a.id, track: 1, start: 0, len: 8 });
    const raw = await renderSteps(s, 8, { sampleRate: 48000, tail: 0, configure: (e) => e.bypassLimiter() });
    const data = raw.getChannelData(0);
    check('a sharp volume cut follows the music through eight compressors',
      data[0] > 0.09 && data[12000] > 0.09 && data.at(-1) === 0, [data[0], data[12000], data.at(-1)]);
  }
  return log.join('\n');
})()
