// Exercise tempo changes, exact crop boundaries, channel isolation and automation in WebKit.
(async () => {
  const { sliceClip } = await import('./src/clipedit.js');
  const { Store } = await import('./src/state.js');
  const { renderSteps } = await import('./src/audio/render.js');
  const { valueToNorm } = await import('./src/automation.js');
  const SR = 44100;
  const log = [];
  const check = (label, ok, detail = '') => log.push((ok ? 'ok ' : 'FAIL ') + label + (ok ? '' : ' ' + detail));
  function volume(data, start, end) {
    let peak = 0;
    for (let i = Math.floor(start * SR); i < Math.floor(end * SR); i++) peak = Math.max(peak, Math.abs(data[i]));
    return peak;
  }
  function hz(data, start, end) {
    let cycles = 0;
    for (let i = Math.floor(start * SR); i < Math.floor(end * SR); i++) if (data[i] < 0 && data[i + 1] >= 0) cycles++;
    return cycles / (end - start);
  }
  const render = async (s, end, opts = {}) => (await renderSteps(s, end, {
    sampleRate: SR, tail: 0, configure: (e) => e.bypassLimiter(), ...opts,
  })).getChannelData(0);

  {
    const song = new Store();
    song.project.bpm = 120;
    song.project.mode = 'song';
    const buffer = new AudioBuffer({ sampleRate: SR, length: SR * 2 });
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.15 * Math.sin(i * i * 0.0000002) + 0.15;
    const sampleId = song.addSample('Held', new ArrayBuffer(8), buffer);
    const ch = song.addChannel({ type: 'sampler', name: 'Held', sampleId, mixer: 5 });
    Object.assign(ch.params, { attack: 0.65, gate: true });
    song.addNote(song.currentPattern, ch.id, { s: 0, l: 11, p: 60, v: 1 });
    const c = song.addClip({ pat: song.currentPattern.id, track: 0, start: 0, len: 16 });
    sliceClip(song, c, 2);
    const full = await render(song, 12);
    const part = await render(song, 12, { from: 4, only: new Set([c.id]) });
    let error = 0;
    for (let i = 0; i < part.length; i++) error = Math.max(error, Math.abs(part[i] - full[i + SR / 2]));
    check('a held sampler is frame aligned across a cut and a partial render', error < 0.0001 && volume(part, 0, 0.8) > 0.02, error);
    song.project.mode = 'pattern';
    const lead = song.addChannel({ type: 'synth', name: 'Lead' });
    Object.assign(lead.params, { mix: 0, wave1: 'sine', sub: 0, noise: 0, unison: 1, release: 0.1, cutoff: 10000, sustain: 1 });
    ch.mute = true;
    song.addNote(song.currentPattern, lead.id, { s: 0, l: 12, p: 57 });
    song.addNote(song.currentPattern, lead.id, { s: 2, l: 4, p: 69, sl: true });
    const during = await render(song, 12, { from: 4 });
    const after = await render(song, 12, { from: 7 });
    const f = [hz(during, 0.01, 0.11), hz(during, 0.32, 0.52), hz(after, 0.05, 0.45)];
    check('a seek resumes a slide from its current pitch and keeps a completed bend', Math.abs(f[0] - 338) <= 13 &&
      Math.abs(f[1] - 440) < 6 && Math.abs(f[2] - 440) < 4, f);
  }

  const s = new Store();
  s.project.mode = 'song';
  s.project.bpm = 120;
  const tone = new AudioBuffer({ length: SR * 2, sampleRate: SR });
  for (let i = 0; i < tone.length; i++) tone.getChannelData(0)[i] = Math.sin(2 * Math.PI * 220 * i / SR) / 4;
  const id = s.addSample('220 Hz', new ArrayBuffer(1), tone);
  const clip = s.addClip({ type: 'audio', sampleId: id, track: 0, start: 0, len: 6 });
  {
    const original = await render(s, 6);
    for (const bus of [0, 6]) {
      s.project.playlist.tracks[0].mixer = bus;
      const peaks = [];
      for (const extra of [false, true]) {
        const data = await render(s, 6, { configure(engine) {
          engine.bypassLimiter();
          if (extra) engine.ctx.createStereoPanner().connect(engine.track(bus).input);
        } });
        peaks.push(volume(data, 0.01, 0.2));
      }
      check('a mono clip retains its level with or without a silent stereo neighbour on bus ' + bus,
        peaks.every((v) => Math.abs(v - 0.25) < 1e-4), peaks);
    }
    s.project.playlist.tracks[0].mixer = 0;
    clip.fadeIn = clip.fadeOut = 6;
    const faded = await render(s, 6);
    const seek = await render(s, 6, { from: 3 });
    const reference = volume(original, 0.37, 0.39);
    const middle = volume(faded, 0.37, 0.39) / reference;
    const resumed = volume(seek, 0.005, 0.02) / reference;
    check('overlapping full-length fades meet at a quarter of the original gain', Math.abs(middle - 0.25) < 0.01, middle);
    check('seeking into overlapping fades picks up at the same level', Math.abs(resumed - middle) < 0.01, resumed);
    delete clip.fadeIn;
    delete clip.fadeOut;
  }
  {
    const offset = 0.15;
    const signal = new AudioBuffer({ length: SR * 2, sampleRate: SR });
    const pcm = signal.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.33 + 0.1 * Math.sin(i * 0.43);
    for (const mode of ['natural', 'resample', 'stretch']) {
      const graph = new Store();
      graph.project.bpm = mode === 'natural' ? 120 : 123.5;
      graph.project.mode = 'song';
      const sampleId = graph.addSample('Test', new ArrayBuffer(1), signal);
      const c = graph.addClip({ type: 'audio', sampleId, track: 0, start: 0, len: 11, offset,
        ...(mode === 'natural' ? {} : { stretch: { mode, bpm: 110 }, reverse: true,
          fadeIn: 8, fadeOut: 9, fadeInCurve: 'smooth', fadeOutCurve: 'equalPower', fadeInTension: 0.5 }) });
      const whole = await render(graph, 11);
      const right = sliceClip(graph, c, 3.125);
      sliceClip(graph, right, 7.75);
      graph.emit('playlist');
      const parts = await render(graph, 11);
      check(mode + ' fractional cuts are sample-identical to uncut playback',
        volume(parts, 0.3, 0.8) > 0.01 && parts.length === whole.length && parts.every((v, i) => v === whole[i]));
      const isolated = await render(graph, 11, { only: new Set([right.id]) });
      check(mode + ' can still render a single cut independently',
        volume(isolated, 0.01, 0.3) < 0.00001 && volume(isolated, 0.47, 0.6) > 0.01 && volume(isolated, 1.05, 1.25) < 0.00001);
    }
  }
  {
    const graph = new Store();
    graph.project.mode = 'song';
    graph.project.bpm = 120;
    graph.project.playlist.autoCrossfades = true;
    const signal = new AudioBuffer({ length: SR * 2, sampleRate: SR });
    signal.getChannelData(0).fill(0.25);
    const sampleId = graph.addSample('Test level', new ArrayBuffer(1), signal);
    const make = (start) => graph.addClip({ type: 'audio', sampleId, track: 0, start, len: 8 });
    const a = make(0), b = make(4);
    const both = await render(graph, 12);
    const steady = (v) => Math.abs(v - 0.25) < 0.0002;
    check('automatic crossfades hold a constant level throughout the overlap',
      both.subarray(SR * 0.4, SR * 1.1).every(steady) && !a.fadeOut && !b.fadeIn);
    const left = await render(graph, 12, { only: new Set([a.id]) });
    const right = await render(graph, 12, { only: new Set([b.id]) });
    check('isolated fades add back to the actual mix', left.every((v, i) => Math.abs(v + right[i] - both[i]) < 1e-6) &&
      Math.abs(left[SR * 0.75] - 0.125) < 0.0002);
    sliceClip(graph, b, 6.125);
    sliceClip(graph, a, 5.75);
    const cut = await render(graph, 12);
    check('slices across an automatic blend preserve the exact output', cut.every((v, i) => v === both[i]));
  }
  {
    const graph = new Store();
    graph.project.bpm = 120;
    graph.project.mode = 'song';
    const signal = new AudioBuffer({ length: 2 * SR, sampleRate: SR });
    const pcm = signal.getChannelData(0);
    pcm.fill(0.75);
    pcm.fill(0.25, SR * 0.5, SR * 0.75);
    pcm.fill(-0.5, SR * 1.25, SR * 1.5);
    const sampleId = graph.addSample('Bounded trim', new ArrayBuffer(1), signal);
    const c = graph.addClip({ type: 'audio', sampleId, start: 0, track: 0, offset: 4, len: 2, pitch: 7 });
    for (const mode of ['natural', 'stretch', 'resample']) {
      if (mode !== 'natural') c.stretch = { mode, bpm: 120 };
      for (const reverse of [false, true]) {
        c.reverse = reverse;
        const data = await render(graph, 2);
        const target = reverse ? -0.5 : 0.25;
        check(mode + ' pitch shift stays inside the ' + (reverse ? 'reversed' : 'forward') + ' trim',
          data.subarray(0, Math.floor(SR * 0.24)).every((v) => Math.abs(v - target) < 0.001));
      }
    }
  }
  {
    // A DC signal exposes even single-frame gaps or double starts where
    // a long stretch switches blocks or a tempo change alters its rate.
    const graph = new Store();
    graph.project.mode = 'song';
    graph.project.bpm = 123.5;
    const signal = new AudioBuffer({ length: 5 * 48000, sampleRate: 48000 });
    signal.getChannelData(0).fill(0.25);
    const sampleId = graph.addSample('Constant level', new ArrayBuffer(1), signal);
    const c = graph.addClip({ type: 'audio', sampleId, track: 0, start: 0, len: 25.25, offset: 0.25 });
    const target = { kind: 'tempo' };
    const a = graph.addAutomation({ name: 'Ramp', target, value: valueToNorm(graph, target, 142), len: 16 });
    a.points[1].y = valueToNorm(graph, target, 89);
    graph.addClip({ type: 'auto', autoId: a.id, start: 4, len: 16, track: 1 });
    for (const mode of ['natural', 'stretch', 'resample']) {
      if (mode !== 'natural') c.stretch = { mode, bpm: 149.6 };
      for (const pitch of [-5, 0, 7]) {
        c.pitch = pitch;
        c.reverse = pitch < 0;
        graph.emit('playlist');
        const sampleRate = pitch < 0 ? 8000 : SR;
        const data = await render(graph, c.len, { sampleRate, from: pitch ? 0 : 1.5 });
        check(mode + ' blocks are continuous across a tempo ramp at ' + pitch + ' semitones',
          data.subarray(16, -Math.ceil(sampleRate / 90)).every((v) => Math.abs(v - 0.25) < 0.00005));
      }
    }
  }
  const target = { kind: 'tempo' };
  const auto = s.addAutomation({ name: 'Half tempo', target, value: valueToNorm(s, target, 60), len: 4 });
  s.addClip({ type: 'auto', autoId: auto.id, track: 2, start: 2, len: 4 });
  for (const mode of ['natural', 'stretch', 'resample']) {
    if (mode !== 'natural') clip.stretch = { mode, bpm: 120 };
    const data = await render(s, 6);
    check(mode + ' keeps playing through the tempo change', volume(data, 1.1, 1.2) > 0.14);
    const f = hz(data, 0.55, 1.15);
    check(mode + ' pitch after the change', Math.abs(f - (mode === 'resample' ? 110 : 220)) < 4, f + ' Hz');
    const seek = await render(s, 6, { from: 3.5 });
    check(mode + ' seek uses the same pitch', Math.abs(hz(seek, 0.05, 0.55) - f) < 4);
  }
  s.project.playlist.tracks[1].solo = true;
  const isolated = await render(s, 6);
  check('playlist solo excludes audio from other lanes', volume(isolated, 0, 1) === 0);
  s.project.playlist.tracks[0].solo = true;
  const alongside = await render(s, 6);
  check('multiple soloed tracks retain tempo automation from a separate lane', volume(alongside, 1.1, 1.2) > 0.14);
  s.project.playlist.tracks[0].solo = s.project.playlist.tracks[1].solo = false;
  const solo = await render(s.renderCopy({ solo: 1 }), 6);
  check('a channel stem excludes unconnected playlist audio', volume(solo, 0, 1) === 0);
  s.addNote(s.currentPattern, 1, { s: 0, l: 1, p: 60, v: 1 });
  clip.mute = true;
  const muted = await render(s, 6);
  check('a muted song renders silence even when there are notes in the rack', volume(muted, 0, 1) === 0);
  {
    const range = new Store();
    range.project.mode = 'song';
    range.project.bpm = 120;
    const pat = range.currentPattern;
    for (const step of [0.75, 1.75, 2.125, 2.25, 2.5]) range.addNote(pat, 1, { p: 60, s: step, l: 0.1 });
    range.addClip({ pat: pat.id, track: 0, start: 0, len: 8 });
    const tempo = range.addAutomation({ name: 'Tempo', target, value: valueToNorm(range, target, 60), len: 4 });
    range.addClip({ type: 'auto', autoId: tempo.id, track: 1, start: 2, len: 4 });
    const starts = [];
    await render(range, 2.25, { from: 1.25, configure(e) {
      e.playNote = (_ch, _p, _v, time) => starts.push(time);
    } });
    check('fractional exports keep tempo changes on the project grid', starts.length === 2 && starts[0] === 0.0625 && starts[1] === 0.125, starts.join(', '));
    const cut = [];
    await render(range, 2.25, { from: 0, tail: 0.5, configure(e) { e.playNote = (_ch, _p, _v, time) => cut.push(time); } });
    check('a render tail does not trigger notes at or beyond the selection end', cut.length === 3, cut.join(', '));
  }
  {
    const fx = new Store();
    fx.project.mode = 'song';
    fx.project.bpm = 120;
    fx.project.mixer[1].fx[0] = { type: 'delay', on: true, params: { mix: 0.25 } };
    const knob = { kind: 'fx', track: 1, slot: 0, key: 'mix' };
    const a = fx.addAutomation({ name: 'Wet', target: knob, value: 0, len: 9 });
    a.points = [{ x: 0, y: 0, curve: 'hold' }, { x: 2.5, y: 1, curve: 'hold' }, { x: 5, y: 0 }];
    fx.addClip({ type: 'auto', track: 0, autoId: a.id, start: 0, len: 9 });
    const heard = [];
    const before = fx.snapshot();
    await render(fx, 9, { configure(e) {
      e.setEffectParam = (_track, _slot, _key, v) => heard.push([v, e.ctx.currentTime]);
    } });
    const jump = heard.find(([v]) => v === 1);
    const back = heard.find(([v, at]) => v === 0 && at > 0.5);
    check('FX changes occur in the right offline audio block', jump && back && Math.abs(jump[1] - 0.3125) <= 128 / SR && Math.abs(back[1] - 0.625) <= 128 / SR, JSON.stringify(heard));
    check('rendering does not write automation into the preset', fx.snapshot() === before);
  }
  {
    const store = new Store();
    const listeners = () => [...store._l.values()].reduce((n, set) => n + set.size, 0);
    const before = listeners();
    const fail = () => { throw new Error('render test error'); };
    const attempt = async (opts) => {
      let timer;
      try {
        return await Promise.race([
          render(store, 12, opts).then(() => 'completed', (e) => e.name === 'AbortError' ? e.name : e.message),
          new Promise((resolve) => { timer = setTimeout(() => resolve('stalled'), 4000); }),
        ]);
      } finally { clearTimeout(timer); }
    };
    check('a configuration failure releases engine listeners', await attempt({ configure: fail }) === 'render test error' && listeners() === before);
    const contexts = [];
    const capture = (e) => contexts.push(e.ctx);
    const rejected = await attempt({ configure: capture, onProgress: (f) => { if (f > 0 && f < 1) fail(); } });
    check('a scheduling error rejects the render and releases listeners', rejected === 'render test error' && listeners() === before, rejected);
    const ctl = new AbortController();
    let active, ran = 0;
    const stopped = await attempt({
      configure: (engine) => { capture(engine); active = engine; }, signal: ctl.signal,
      onProgress: (f) => {
        if (!(f > 0 && f < 1)) return;
        for (const t of [0.02, 0.04, 0.06]) active.atRenderTime(active.ctx.currentTime + t, () => ran++);
        ctl.abort();
      },
    });
    check('cancelling from a render callback releases listeners', stopped === 'AbortError' && listeners() === before, stopped);
    check('already-cancelled renders never set up the graph', await attempt({ signal: ctl.signal, configure: fail }) === 'AbortError');
    for (let i = 0; i < 120 && contexts.some((c) => c.state !== 'closed'); i++) await new Promise((r) => setTimeout(r, 20));
    check('aborted and failed offline contexts drain instead of remaining suspended',
      contexts.length === 2 && contexts.every((c) => c.state === 'closed'), JSON.stringify(contexts.map((c) => c.state)));
    check('draining the context never runs abandoned automation callbacks', ran === 0, ran);
    const recovery = await attempt({});
    check('a new render still completes after a failed one', recovery === 'completed' && listeners() === before, recovery);
  }
  return log.join('\n');
})()
