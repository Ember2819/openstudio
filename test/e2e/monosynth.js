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
  const { renderSteps } = await import('./src/audio/render.js');
  store.project.mode = 'pattern';
  store.project.masterPitch = 0;
  store.project.bpm = 120;
  for (const ch of store.project.channels) ch.mute = ch !== synth;
  synth.params.glide = 0.125;
  synth.params.release = 0.03;
  async function render(notes, from = 0) {
    store.currentPattern.notes = { [synth.id]: notes.map(([p, s, l, sl]) => ({ p, s, l, v: 0.9, sl })) };
    store.emit('notes');
    const out = await renderSteps(store, 16, { from, tail: 0 });
    const data = out.getChannelData(0);
    return (start, end, expected, tolerance = 8) => {
      let count = 0, peak = 0;
      for (let i = Math.round(start * out.sampleRate) + 1; i < Math.round(end * out.sampleRate); i++) {
        if (data[i - 1] < 0 && data[i] >= 0) count++;
        peak = Math.max(peak, Math.abs(data[i]));
      }
      return peak > 0.005 && Math.abs(count / (end - start) - expected) < tolerance;
    };
  }
  const held = [45, 0, 16], octave = [57, 4, 6];
  const nested = await render([held, octave, [69, 6, 2]]);
  ok('rendered legato returns through two earlier pitches without a new attack',
    nested(0.2, 0.45, 110) && nested(0.63, 0.74, 220, 11) && nested(0.88, 0.99, 440, 11) &&
    nested(1.13, 1.24, 220, 11) && nested(1.45, 1.93, 110));
  const resumed = await render([held, octave], 6);
  ok('seeking into the overlap keeps both the current pitch and the eventual return',
    resumed(0.1, 0.4, 220) && resumed(0.7, 1.2, 110));
  const brief = await render([held, [57, 4, 0.5]]);
  ok('reversing a glide halfway starts from the pitch reached so far',
    brief(0.5, 0.64, 135, 14) && brief(0.72, 0.95, 110));
  const unordered = await render([held, [57, 4.8, 3], [69, 4, 2]]);
  ok('unsorted fractional hits change pitch in time order', unordered(0.76, 0.95, 220) && unordered(1.4, 1.9, 110));
  const slideBack = await render([held, octave, [69, 6, 1, true]]);
  ok('a slide applied to the covering note does not detune the note underneath it',
    slideBack(0.93, 1.21, 440) && slideBack(1.5, 1.95, 110));
  return log.join('\n');
})()
