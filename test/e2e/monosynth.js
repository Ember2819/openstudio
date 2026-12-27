(async () => {
  const { store, engine, input } = window.openstudio;
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const synth = store.addChannel({ type: 'synth', name: 'Mono test', preset: {
    wave1: 'sine', wave2: 'sine', mix: 0, sub: 0, cutoff: 18000, envAmt: 0, keytrack: 0,
    sustain: 1, attack: 0.002, decay: 0.01, release: 0.18, glide: 0.1, mono: true,
  } });
  const time = () => engine.ctx.currentTime;
  const play = (key, pitch) => input.noteOn(key, pitch, 0.38);
  const newest = () => [...engine.voices].filter((v) => v.channelId === synth.id && v.cutAt == null).at(-1);
  play('a', 60);
  const original = newest();
  await wait(80);
  play('b', 67);
  await wait(65);
  input.noteOff('a');
  ok('releasing the earlier key holds the new pitch on the original voice',
    newest() === original && original.pitchAbs === 67 && !original.released && original.end === Infinity);
  input.noteOff('b');
  ok('last key up starts the release', original.released && original.noteEnd <= time() && Number.isFinite(original.end));
  await wait(32);
  play('c', 55);
  const fresh = newest();
  ok('a fresh attack during a release gets a new voice', fresh !== original && fresh.pitchAbs === 55 && !fresh.released);
  await wait(530);
  let peak = 0;
  for (let i = 0; i < 10; i++) {
    peak = Math.max(peak, ...engine.readLevels(0));
    await wait(20);
  }
  ok('a held note remains audible past the previous source stop', peak > 0.005);
  store.project.masterPitch = 1;
  play('d', 60);
  play('e', 72);
  input.noteOff('e');
  ok('mono legato returns to the previous transposed key', fresh.pitchAbs === 61 && !fresh.released);
  const pattern = engine.playNote(synth, 48, 0.6, time(), 2);
  const preview = engine.preview(synth, 74);
  const slide = engine.playNote(synth, 52, 0.5, time(), 0.4, { sl: true });
  ok('audition, held notes and the scheduled phrase have separate glide histories',
    pattern !== preview && pattern !== fresh && preview !== fresh && slide === pattern &&
    pattern.bend === 4 && !fresh.bend && !preview.bend && fresh.pitchAbs === 61);
  input.noteOff('d');
  ok('auditioning and slide notes keep the key stack alive', fresh.pitchAbs === 56 && !fresh.released);
  input.setSustain(true);
  input.noteOff('c');
  ok('pedal holds the last key', !fresh.released && fresh.end === Infinity);
  input.setSustain(false);
  ok('pedal release affects only live input', fresh.released && pattern.noteEnd > time() && pattern.cutAt == null);
  play('f', 64);
  const cut = newest();
  engine.killAll();
  const end = cut.end;
  input.allOff();
  ok('releasing a key after Stop cannot postpone the cut', cut.end === end && cut.cutAt != null);
  return log.join('\n');
})()
