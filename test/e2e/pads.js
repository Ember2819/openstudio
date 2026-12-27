// Exercise the real stereo mixer, including pad-specific inserts, keys,
// choke groups and deterministic choices across independent offline passes.
(async () => {
  const { Store } = await import('./src/state.js');
  const { renderStems, renderSteps } = await import('./src/audio/render.js');
  const { makeLayer, patchPad } = await import('./src/audio/pads.js');
  const { Engine } = await import('./src/audio/engine.js');
  const { valueToNorm } = await import('./src/automation.js');
  const log = [];
  const check = (what, ok, detail = '') => log.push((ok ? 'ok ' : 'FAIL ') + what + (ok ? '' : ' ' + JSON.stringify(detail)));
  const rate = 24000;
  const settings = { sampleRate: rate, tail: 0, configure: (e) => e.bypassLimiter() };
  const at = (buf, sec, side = 0) => buf.getChannelData(side)[Math.floor(sec * rate)];
  const near = (x, y) => Math.abs(x - y) < 1e-5;
  function kit(emptyPads = true) {
    const s = new Store();
    s.project.bpm = 120;
    const ch = s.addChannel({ name: 'Kit', type: 'pads', mixer: 5, emptyPads });
    const use = (index, props) => s.setPads(ch.id, patchPad(s, ch.pads, index, props));
    const sample = (level, length = 1) => {
      const b = new AudioBuffer({ length: Math.round(rate * length), sampleRate: rate, numberOfChannels: 2 });
      for (let i = 0; i < 2; i++) b.getChannelData(i).fill(level);
      return makeLayer({ sampleId: s.addSample('Hit', new ArrayBuffer(1), b) });
    };
    const note = (key, start = 0, v = 1, p = s.currentPattern) => s.addNote(p, ch.id, { p: key, v, s: start, l: 0.125 });
    return { s, ch, use, sample, note };
  }
  {
    const { s, ch, sample, note, use } = kit();
    const low = sample(0.12, 0.1), high = sample(-0.24, 0.1);
    use(0, { layers: [{ ...low, max: 50 }, { ...high, min: 80 }] });
    note(36, 0, 0.25);
    note(36, 1, 0.5);
    note(36, 2, 1);
    note(37, 3, 1);
    note(25, 4, 1);
    const hits = async () => {
      const buffer = await renderSteps(s, 5, settings);
      return [0, 1, 2, 3, 4].map((n) => at(buffer, n / 8 + 0.05));
    };
    const a = await hits();
    ch.params.velocity = false;
    const b = await hits();
    check('velocity bands select only the intended samples and never fill gaps or unmapped notes',
      a[0] > 0.001 && near(a[0] * -8, a[2]) && !a[1] && !a[3] && !a[4], a);
    check('disabling velocity gain still selects the correct layer', near(b[0] * -2, b[2]) && near(b[0], a[0] * 4), b);
  }
  {
    const { s, sample, note, use } = kit();
    const layers = [sample(0.1, 0.1), sample(-0.2, 0.1)];
    use(0, { layers, mode: 'cycle' });
    for (let i = 0; i < 4; i++) note(36, i);
    const hits = async () => {
      const buf = await renderSteps(s, 4, settings);
      return [0, 1, 2, 3].map((i) => at(buf, i / 8 + 0.05));
    };
    const cycle = await hits();
    check('round robin advances once per hit and starts again on a fresh pass',
      cycle[0] > 0 && near(cycle[0] * -2, cycle[1]) && near(cycle[0], cycle[2]) && String(cycle) === String(await hits()), cycle);
    use(0, { mode: 'random' });
    const random = await hits();
    check('random variations avoid immediate repeats and agree across separate renders',
      random.every((v, i) => !i || Math.sign(v) !== Math.sign(random[i - 1])) && String(random) === String(await hits()), random);
  }
  {
    const { s, ch, sample, note, use } = kit();
    s.project.mode = 'song';
    const part = s.currentPattern;
    note(36, 0);
    const snare = note(38, 0);
    s.addClip({ pat: part.id, track: 0, start: 0, len: 4 });
    const layer = sample(0.12);
    use(0, { layers: [layer] });
    use(2, { mixer: 6, layers: [layer, layer] });
    const target = { kind: 'channel', id: ch.id, param: 'vol' };
    const a = s.addAutomation({ name: 'Mute', target, value: valueToNorm(s, target, 0), len: 2 });
    s.addClip({ type: 'auto', autoId: a.id, track: 1, start: 2, len: 2 });
    const render = () => renderStems(s, 4, [5, 6], settings);
    const { master, stems } = await render();
    const basic = at(stems.get(5), 0.1), stacked = at(stems.get(6), 0.1);
    check('layered pads reach the chosen inserts and sum once at the master',
      basic > 0.01 && near(stacked, basic * 2) && near(at(master, 0.1), basic * 3), [basic, stacked, at(master, 0.1)]);
    check('channel automation reaches both outputs', at(stems.get(5), 0.32) === 0 && at(stems.get(6), 0.32) === 0);
    use(2, { solo: true, gain: 0.5, pan: -1 });
    const solo = await render();
    check('pad solo, gain and pan affect only the intended route', !at(solo.stems.get(5), 0.1) &&
      !at(solo.stems.get(6), 0.1, 1) && at(solo.stems.get(6), 0.1) > 0.01);
    snare.pan = 1;
    const panned = await render();
    check('note pan stays upstream of the pad gain, pan and chosen insert', !at(panned.stems.get(5), 0.1, 1) &&
      !at(panned.stems.get(6), 0.1, 1) && at(panned.stems.get(6), 0.1) > 0.01);
    ch.mute = true;
    check('channel mute silences alternate routes too', !(await render()).master.getChannelData(0).some(Boolean));
  }
  {
    const { s, ch, use, sample } = kit();
    use(0, { layers: [sample(0.1), sample(0.15)], cutBy: 3 });
    use(1, { layers: [sample(0.04, 0.04)], cut: 3 });
    const hits = async (laterFirst) => {
      const ctx = new OfflineAudioContext(2, rate / 2, rate);
      const e = new Engine(s, ctx);
      e.bypassLimiter();
      const late = () => e.playNote(ch, 37, 1, 0.125, 0.005);
      if (laterFirst) late();
      e.playNote(ch, 36, 1, 0, 0.005);
      if (!laterFirst) late();
      const b = await ctx.startRendering();
      e.dispose();
      return b;
    };
    for (const order of [false, true]) {
      const b = await hits(order);
      check('a later choke stops all stacked layers even when scheduled ' + (order ? 'first' : 'last'),
        at(b, 0.08) > 0.01 && at(b, 0.15) > 0.001 && Math.abs(at(b, 0.25)) < 0.00001, [at(b, 0.08), at(b, 0.15), at(b, 0.25)]);
    }
    use(0, { gate: true, cutBy: 0 });
    const gated = await hits(false);
    check('gate follows note length instead of playing the whole sample', at(gated, 0.003) > 0.01 && Math.abs(at(gated, 0.25)) < 0.00001);
  }
  {
    const { s, note } = kit(false);
    for (let i = 0; i < 16; i++) note(i + 36, i / 2, 0.6);
    const b = await renderSteps(s, 8, settings);
    const data = b.getChannelData(0);
    check('the starter kit is playable before importing any samples', data.every(Number.isFinite) && data.some((v) => Math.abs(v) > 0.05));
  }
  return log.join('\n');
})()
