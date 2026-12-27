// A constant loop and a negative tail make the release point directly observable.
(async () => {
  const { playSoundfont } = await import('./src/audio/soundfont.js');
  const { loadSoundfont } = await import('./src/audio/engine.js');
  const log = [];
  const ok = (title, match, details) => log.push((match ? 'ok ' : 'FAIL ') + title + (match ? '' : ' ' + JSON.stringify(details)));
  const rate = 48000;
  const make = () => new OfflineAudioContext(1, 2 * rate, rate);
  const wave = new AudioBuffer({ length: rate * 0.4, sampleRate: rate });
  wave.getChannelData(0).fill(0.2);
  wave.getChannelData(0).fill(-0.2, rate * 0.2);
  const region = {
    rootKey: 60, scale: 100, tuneCents: 0, loop: true, loopUntilRelease: true, start: 0, loopStart: rate / 10, loopEnd: rate / 5,
    rate, fc: 13500, q: 0, modEnv: { toFc: 0 }, mod: { toFc: 0, toPitch: 0 }, vib: { toPitch: 0 },
    attenDb: 0, delay: 0, attack: 0.01, hold: 0, sustainDb: 0, decay: 0, release: 0.7, pan: 0,
  };
  const play = (ctx, params = {}, options = {}) => {
    const { t = 0, dur = 0.83, elapsed = 0, key = 60, bank = 0, exclusive = new Map() } = options;
    const sf = { match: () => [{ ...region, ...params }], audioBuffer: () => wave };
    return playSoundfont(ctx, ctx.destination, sf, { bank }, key, 1, t, dur, {}, exclusive, 1, elapsed);
  };
  const samples = async (ctx, at) => {
    const d = (await ctx.startRendering()).getChannelData(0);
    return at.map((sec) => d[Math.round(rate * sec)]);
  };
  for (const key of [60, 72]) {
    const ctx = make();
    const exit = key === 60 ? 0.9 : 0.85;
    const voice = play(ctx, {}, { key });
    const data = await samples(ctx, [0.03, 0.41, 0.82, exit - 0.001, exit + 0.001, 1.12]);
    ok('mode 3 holds through the last loop then plays its tail at key ' + key,
      data.slice(0, 3).every((v) => Math.abs(v - 0.48) < 0.001) && data[3] > 0.12 && data[4] < -0.12 && data[5] === 0 &&
      voice.end < 1.2, data);
  }
  {
    const ctx = make();
    const voice = play(ctx, { loopUntilRelease: false, sustainDb: 100, decay: 0.7 }, { bank: 128, dur: 0.015 });
    const data = await samples(ctx, [0.05, 0.75]);
    ok('a decaying drum ignores early key-up but frees every looping source', data[0] > 0.2 && data[1] === 0 &&
      voice.end < 0.75 && voice.blockEnds.has(voice.nodes[0]), data);
  }
  {
    const ctx = make();
    const voice = play(ctx, { loopUntilRelease: false, release: 0.05 }, { bank: 128, dur: Infinity });
    ok('a sustaining drum-bank effect can be held', voice.end === Infinity);
    voice.release(0.5);
    const data = await samples(ctx, [0.48, 0.7]);
    ok('releasing a sustained effect in a kit ends the voice', data[0] > 0.4 && data[1] === 0 && voice.end < 0.7, data);
  }
  {
    const ctx = make(), exclusive = new Map();
    const fire = (t) => play(ctx, { loopUntilRelease: false, exclusive: 2 }, { t, dur: 1, exclusive, bank: 128 });
    const a = fire(0), c = fire(0.3), b = fire(0.15);
    const data = await samples(ctx, [0.1, 0.22, 0.34]);
    ok('arbitrary lane order chokes only earlier strikes', a.cutAt === 0.15 && b.cutAt === 0.3 && c.cutAt == null &&
      data.every((v) => Math.abs(v - 0.48) < 0.002), data);
  }
  {
    const ctx = make();
    const env = { loopUntilRelease: false, delay: 0.04, attack: 0.2, hold: 0.06, decay: 1.15, sustainDb: 12 };
    play(ctx, env, { dur: 1 });
    const full = await samples(ctx, [0.12, 0.27, 0.38, 0.67]);
    const resumed = [];
    for (const elapsed of [0.10, 0.25, 0.36, 0.65]) {
      const partial = make();
      play(partial, env, { elapsed });
      resumed.push(...await samples(partial, [0.02]));
    }
    ok('restarting in attack, hold and decay preserves their level', full.every((v, i) => Math.abs(resumed[i] - v) < 0.001), { full, resumed });
  }
  {
    const ctx = make();
    const bank = await loadSoundfont();
    const kit = bank.getPreset(128, 25);
    const hits = [35, 41, 48, 54, 56, 63, 81, 84].map((key) =>
      playSoundfont(ctx, ctx.destination, bank, kit, key, 1, 0, 0.125, {}, new Map(), 9));
    ok('looping hits in the bundled 808/909 kit retire after their natural decay',
      hits.every((v) => v && v.end > 0.125 && v.end < 45), hits.map((v) => v?.end));
    const early = bank.presets.flatMap((p) => bank.regions(p)).filter((r) => r.loopStart < r.start && r.loop);
    ok('a first pass can start inside a loop without removing earlier samples from later passes',
      early.every((r) => bank.audioBuffer(r).length === r.end - r.loopStart && r.bufferStart === r.loopStart), early.length);
    await ctx.startRendering();
  }
  return log.join('\n');
})()
