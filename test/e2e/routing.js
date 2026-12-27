// Measure the real Web Audio graph. Constant test buffers make even a one-frame leak detectable.
(async () => {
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
  m[2].fx[1] = null;
  e.syncFx(2);
  check('deleting an effect releases its scheduler', !e.stepped.size);
  s.load(s.serialize());
  check('opening a new session replaces live effects with fresh instances', e.fxInstances.get('1:0') !== sidechain);
  e.dispose();
  check('engine disposal releases effects', e.fxInstances.size === 0);
  return log.join('\n');
})()
