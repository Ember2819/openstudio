// Repeated offline passes must agree even when the live engine would steal
// a voice, the noise buffer is now warm or an effect picks a fresh impulse.
(async () => {
  const { Store } = await import('./src/state.js');
  const { renderSteps, renderStems } = await import('./src/audio/render.js');
  const { exportPlan, exportBuffer, renderOptions, renderExport } = await import('./src/audio/export.js');
  const log = [];
  const check = (name, ok, detail) => log.push((ok ? 'ok ' : 'FAIL ') + name + (ok ? '' : ' ' + detail));
  const delta = (a, b) => {
    let error = 0;
    for (let i = 0; i < a.length; i++) error = Math.max(error, Math.abs(a[i] - b[i]));
    return error;
  };
  const settings = { sampleRate: 22050, tail: 0 };
  const blank = () => {
    const store = new Store();
    store.project.mode = 'pattern';
    store.project.bpm = 120;
    return store;
  };
  {
    // 161 short, future onsets in the first scheduling buffer. None of
    // them should start early or choke the first sustained hit.
    const store = blank();
    store.addNote(store.currentPattern, store.selectedChannel.id, { s: 0, l: 1, p: 60, v: 1 });
    const first = async () => (await renderSteps(store, 4, settings)).getChannelData(0).slice(0, 2205);
    const reference = await first();
    const sample = new AudioBuffer({ length: 128, sampleRate: settings.sampleRate });
    const sampleId = store.addSample('silent', new ArrayBuffer(1), sample);
    const ch = store.addChannel({ type: 'sampler', name: 'Burst', sampleId, mixer: 5 });
    for (let i = 0; i < 161; i++) store.addNote(store.currentPattern, ch.id, { s: 2 + i / 100, l: 0.01, p: 60, v: 0.5 });
    const actual = await first();
    const d = delta(reference, actual);
    check('look-ahead scheduling never steals earlier offline notes', reference.some((v) => Math.abs(v) > 0.01) && d < 1e-6, d);
  }
  {
    const store = blank();
    const ch = store.addChannel({ type: 'drum', name: 'Noise', voice: 'snare', mixer: 1 });
    store.addNote(store.currentPattern, ch.id, { s: 0, p: 60, l: 1, v: 1 });
    store.addNote(store.currentPattern, ch.id, { s: 4, p: 60, l: 1, v: 1 });
    const first = await renderSteps(store, 8, settings);
    const next = await renderSteps(store, 8, settings);
    const data = first.getChannelData(0);
    const d = delta(data, next.getChannelData(0));
    check('a second render replays exactly the same noise offsets', d < 1e-6, d);
    check('successive strikes in a take still vary', delta(data.subarray(200, 3000), data.subarray(11225, 14025)) > 0.005);
    const m = store.project.mixer;
    m[1].fx[0] = { type: 'reverb', on: true, params: { mix: 0.5, size: 0.4 } };
    m[1].sends[2] = 0.8;
    m[1].master = false;
    // A unity send makes identical test signals on two different passes.
    const tracks = [1, ...Array.from({ length: 14 }, (_, i) => i + 3), 2];
    const { stems } = await renderStems(store, 8, tracks, settings);
    for (let i = 0; i < 2; i++) {
      const a = stems.get(1).getChannelData(i), b = stems.get(2).getChannelData(i);
      const error = delta(a, b);
      check('the separately rendered return matches its source including reverb on side ' + i,
        a.some((v) => Math.abs(v) > 0.01) && error < 1e-5, error);
    }
  }
  {
    const store = blank();
    store.project.mode = 'song';
    store.project.mixer[1].fx[0] = { type: 'reverb', on: true, params: { size: 0.8, mix: 1, pre: 0.12 } };
    store.addNote(store.currentPattern, store.selectedChannel.id, { s: 0, p: 60, l: 1, v: 1 });
    store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 4 });
    const early = async () => {
      const buffer = await renderSteps(store, 4, { tail: 0.2 });
      return Math.max(...buffer.getChannelData(0).subarray(0, 3969));
    };
    const delayed = await early();
    const target = { kind: 'fx', track: 1, slot: 0, key: 'pre' };
    const ramp = store.addAutomation({ name: 'Pre-delay', target, value: 0, len: 4 });
    store.addClip({ track: 1, type: 'auto', autoId: ramp.id, start: 0, len: 4 });
    const immediate = await early();
    check('offline reverb automation updates in audio time without waiting for a UI timer',
      immediate > 0.01 && immediate > 5 * delayed, [delayed, immediate]);
  }
  {
    // Put two impulses precisely on the first and last sample of a selection,
    // plus another immediately outside it to detect tail leaks.
    for (const sampleRate of [8000, 22050, 32000, 44100, 48000, 88200, 96000]) {
      const store = blank();
      store.project.mode = 'song';
      store.project.playlist.tracks[0].mixer = 1;
      const b = new AudioBuffer({ sampleRate, length: sampleRate * 2 });
      const source = b.getChannelData(0);
      const frames = sampleRate / 2;
      source[frames] = source[2 * frames - 1] = source[2 * frames] = 0.1;
      const sampleId = store.addSample('impulses', new ArrayBuffer(1), b);
      store.addClip({ type: 'audio', sampleId, start: 0, track: 0, len: 16 });
      const opts = { range: { start: 4, end: 8 }, sampleRate };
      const matches = (buf) => {
        const ch = buf.getChannelData(0);
        return ch.findIndex((v) => v > 0.01) === 0 && ch.findLastIndex((v) => v > 0.01) === frames - 1;
      };
      const results = [];
      for (const limiter of [true, false]) {
        const plan = exportPlan(store, { ...opts, limiter, tail: 0.05 });
        const mix = await renderExport(store, plan);
        results.push(matches(mix));
        await renderStems(store, plan.to, [1], {
          ...renderOptions(plan),
          async onStem(track, raw) {
            const stem = await exportBuffer(raw, plan, { master: track === 0 });
            results.push(matches(stem));
            if (!track) results.push(delta(mix.getChannelData(0), stem.getChannelData(0)) < 1e-6);
          },
        });
      }
      const loop = await renderExport(store, exportPlan(store, { ...opts, tailMode: 'cut' }));
      check('master, inserts and hard cut retain both boundary impulses at ' + sampleRate + ' Hz',
        loop.length === frames && matches(loop) && results.length === 8 && results.every(Boolean), results);
    }
  }
  return log.join('\n');
})()
