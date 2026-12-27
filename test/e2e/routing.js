// Measure the real Web Audio graph. Constant test buffers make even a one-frame leak detectable.
(async () => {
  const { moveInserts } = await import('./src/mixerorder.js');
  const { Store } = await import('./src/state.js');
  const { Engine } = await import('./src/audio/engine.js');
  const { defaultEffectParams } = await import('./src/audio/effects.js');
  const { faderToGain } = await import('./src/util.js');
  const log = [];
  const check = (label, ok, reason = '') => log.push((ok ? 'ok ' : 'FAIL ') + label + (ok ? '' : ' ' + reason));
  async function measure(label, setup, expected, input = [[1, 0.125]]) {
    const s = new Store();
    setup(s.project.mixer, s.project.channels);
    const ctx = new OfflineAudioContext(2, 2048, 44100);
    const e = new Engine(s, ctx);
    e.bypassLimiter();
    for (const [track, value] of input) {
      const buf = ctx.createBuffer(2, 4096, ctx.sampleRate);
      for (let i = 0; i < 2; i++) buf.getChannelData(i).fill(value);
      if (track === 'channel') {
        const source = ctx.createBufferSource();
        source.buffer = buf;
        source.connect(e.channelNodes.get(1).gain);
        source.start();
      } else e.playAudio(buf, track, 0, 0, buf.duration);
    }
    const out = await ctx.startRendering();
    for (let side = 0; side < 2; side++) {
      const bad = out.getChannelData(side).findIndex((v) => !(Math.abs(v - expected) < 1e-5));
      check(label + ' ' + (side ? 'R' : 'L'), bad < 0, 'frame ' + bad + ' measured ' + out.getChannelData(side)[bad] + ', expected ' + expected);
    }
    e.dispose();
  }
  await measure('unity reference', () => {}, 0.125);
  await measure('master mute', (m) => { m[0].mute = true; }, 0);
  await measure('insert mute from frame zero', (m) => { m[1].mute = true; }, 0);
  await measure('channel mute from frame zero', (_, c) => { c[0].mute = true; }, 0, [['channel', 0.125]]);
  await measure('master fader from frame zero', (m) => { m[0].vol = 0.4; }, 0.125 * faderToGain(0.4));
  await measure('send level from frame zero', (m) => { m[1].master = false; m[1].sends[2] = 0.4; }, 0.125 * faderToGain(0.4));
  const route = (m) => {
    m[1].master = false; m[1].sends[2] = 0.8;
    m[2].master = false; m[2].sends[3] = 0.8;
    m[4].sends[3] = 0.8;
  };
  await measure('solo insert through nested buses without unrelated sources', (m) => {
    route(m); m[1].solo = true;
  }, 0.125, [[1, 0.125], [0, 0.5], [3, 0.2], [4, 0.25]]);
  await measure('solo bus includes its inputs but excludes the parallel dry signal', (m) => {
    route(m); m[1].master = true; m[3].solo = true;
  }, 0.375, [[1, 0.125], [4, 0.25]]);
  await measure('solo never opens a muted bus', (m) => {
    route(m); m[1].solo = true; m[2].mute = true;
  }, 0);

  const s = new Store();
  const m = s.project.mixer;
  const fx = (type, patch) => ({ type, params: { ...defaultEffectParams(type), ...patch }, on: true });
  m[1].fx[0] = fx('sidechain', { source: 2 });
  m[2].fx[1] = fx('shaper');
  const e = new Engine(s, new OfflineAudioContext(2, 2048, 44100));
  const sidechain = e.fxInstances.get('1:0');
  check('key input is active', sidechain.keyFrom === 2);
  m[1].sends[2] = 0.8;
  s.emit('mixer');
  check('changing sends detaches a feedback-prone key input', sidechain.keyFrom == null);
  delete m[1].sends[2];
  s.emit('mixer');
  check('removing the send reconnects the key', sidechain.keyFrom === 2);
  m[2].sends[4] = 0.7;
  s.emit('mixer');
  const src = e.track(2), dest = e.track(4), send = e.sendNodes.get('2:4'), step = e.stepped.get('2:1');
  moveInserts(s, [2], 2);
  check('reordering keeps the original strips, key and effect instances', e.track(4) === src && e.track(3) === dest &&
    e.fxInstances.get('1:0') === sidechain && sidechain.keyFrom === 4 && e.stepped.get('4:1') === step);
  check('reordering preserves send and held-note connections', e.sendNodes.get('4:3') === send && e.channelNodes.get(2).mixer === 4);
  s.undo();
  check('undo restores graph positions without rebuilding delays', e.track(2) === src && e.track(4) === dest &&
    e.sendNodes.get('2:4') === send && e.stepped.get('2:1') === step && sidechain.keyFrom === 2);
  s.project.mixer[2].fx[1] = null;
  e.syncFx(2);
  check('deleting an effect releases its scheduler', !e.stepped.size);
  s.load(s.serialize());
  check('opening a new session replaces live effects with fresh instances', e.fxInstances.get('1:0') !== sidechain);
  e.dispose();
  check('engine disposal releases effects', e.fxInstances.size === 0);
  {
    const { renderSteps } = await import('./src/audio/render.js');
    const store = new Store();
    const p = store.project;
    const m = p.mixer;
    p.bpm = 120;
    p.mode = 'song';
    p.playlist.tracks[0].mixer = 1;
    const sampleRate = 48000;
    const b = new AudioBuffer({ sampleRate, numberOfChannels: 2, length: sampleRate });
    b.getChannelData(0).fill(0.2);
    const sampleId = store.addSample('Left', new ArrayBuffer(1), b);
    store.addClip({ type: 'audio', sampleId, start: 0, track: 0, len: 8 });
    const render = () => renderSteps(store, 4, { sampleRate, limiter: false, tail: 0 });
    m[1].fx[0] = { ...fx('stereo', { width: 0 }), wet: 0.25 };
    const blend = await render();
    check('a quarter-wet mono slot blends the input and effect output independently',
      Math.abs(blend.getChannelData(0)[0] - 0.175) < 1e-6 && Math.abs(blend.getChannelData(1)[0] - 0.025) < 1e-6);
    m[1].bypass = true;
    const dry = await render();
    check('whole-chain bypass preserves the dry signal and individual switches',
      Math.abs(dry.getChannelData(0)[0] - 0.2) < 1e-6 && dry.getChannelData(1)[0] === 0 && m[1].fx[0].on);
    delete m[1].bypass;
    m[1].fx[1] = { ...fx('compressor', { threshold: 0, ratio: 1, gain: 0 }), wet: 0.5 };
    const curve = (target, first, last) => {
      const a = store.addAutomation({ name: 'Level', target, value: first, len: 4 });
      a.points[1].y = last;
      store.addClip({ type: 'auto', autoId: a.id, track: a.id, start: 0, len: 4 });
    };
    curve({ kind: 'slotMix', track: 1, slot: 0 }, 0, 1);
    m[1].master = false;
    m[1].sends = { 2: 0, 3: 0 };
    curve({ kind: 'send', track: 1, to: 2 }, 0, 0.8);
    curve({ kind: 'send', track: 1, to: 3 }, 0.8, 0);
    for (const solo of [false, true]) {
      m[2].solo = solo;
      const result = await render();
      const left = result.getChannelData(0), right = result.getChannelData(1);
      let error = 0;
      for (let i = 1; i < left.length - 1; i++) {
        const t = i / left.length;
        const gain = faderToGain(t * 0.8) + (solo ? 0 : faderToGain((1 - t) * 0.8));
        error = Math.max(error, Math.abs(left[i] - (0.2 - t * 0.1) * gain), Math.abs(right[i] - 0.1 * t * gain));
      }
      check('independent send and slot blend automation stays in time, solo ' + solo, error < 0.00025, error);
    }
  }
  {
    const { renderStems } = await import('./src/audio/render.js');
    const store = new Store();
    const p = store.project;
    p.bpm = 120;
    p.mode = 'song';
    p.playlist.tracks[2].mixer = 9;
    const sampleRate = 44100;
    const b = new AudioBuffer({ sampleRate, numberOfChannels: 1, length: sampleRate });
    b.getChannelData(0).fill(0.25);
    const sampleId = store.addSample('Reference', new ArrayBuffer(1), b);
    const common = { type: 'audio', sampleId, track: 2, start: 0, len: 4 };
    store.addClip({ ...common, pan: -1 });
    store.addClip({ ...common, mixer: 500, pan: 1, gain: 0.5 });
    store.addClip({ ...common, mixer: 0, pan: 1, gain: 0.25 });
    const render = () => renderStems(store, 4, [9, 500], { sampleRate, limiter: false, tail: 0 });
    const pair = (label, buf, left, right) => {
      const correct = (ch, value) => buf.getChannelData(ch).subarray(256, -512).every((n) => Math.abs(n - value) < 0.00001);
      check(label, correct(0, left) && correct(1, right), [buf.getChannelData(0)[1024], buf.getChannelData(1)[1024]]);
    };
    const { master, stems } = await render();
    pair('audio on one lane can pan to its own insert', stems.get(500), 0, 0.125);
    pair('the inherited stem excludes pinned outputs', stems.get(9), 0.25, 0);
    pair('a direct-to-master clip bypasses both insert stems', master, 0.25, 0.1875);
    p.mixer[9].mute = true;
    pair('muting the default insert leaves the other routes playing', (await render()).master, 0, 0.1875);
    p.mixer[500].solo = true;
    pair('solo isolates only the chosen output on a mixed lane', (await render()).master, 0, 0.125);
    p.playlist.tracks[2].mute = true;
    pair('Playlist mute still silences every clip on its lane', (await render()).master, 0, 0);
  }
  return log.join('\n');
})()
