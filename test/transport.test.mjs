// Transport playback: resuming from the exact paused position (no playhead rewind), and song mode with
// nothing placed falling back to the edited pattern so Play is never silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { Transport, scheduleStep } from '../src/audio/transport.js';

/** A store with one instrument channel and notes `spec` = [[step, pitch], ...] in the selected pattern. */
function songStore(spec = []) {
  const store = new Store();
  const ch = store.project.channels[0];
  store.currentPattern.notes[ch.id] = spec.map(([s, p]) => ({ p, s, l: 1, v: 0.8 }));
  store.emit('notes');
  return store;
}

/** A stub engine with a controllable clock and every scheduled event recorded. */
function makeEngine() {
  const calls = [];
  return {
    ctx: { currentTime: 0, state: 'running' },
    ensure() {},
    killAll() {},
    click(time, bar) { calls.push(['click', time, bar]); },
    playNote(ch, p, v, time, len) { calls.push(['note', Math.round(time * 1e6) / 1e6, p, Math.round(len * 1e6) / 1e6]); },
    playAudio(buffer, mixer, time, into, len) { calls.push(['audio', Math.round(time * 1e6) / 1e6, Math.round(into * 1e6) / 1e6, Math.round(len * 1e6) / 1e6]); },
    syncAll() {},
    calls,
  };
}

const noteCalls = (calls) => calls.filter((c) => c[0] === 'note');
const noteAt = (calls, pitch) => noteCalls(calls).find((c) => c[2] === pitch);

/** run `fn`, always stopping playback afterwards so a failed assert can't leave the scheduler running */
function withPlaying(t, fn) {
  try { fn(); } finally { t.stop(); }
}

test('play resumes from the exact paused position (no backward jump)', () => {
  const store = songStore([[0, 60], [4, 62]]);
  const engine = makeEngine();
  const t = new Transport(store, engine);
  withPlaying(t, () => {
    t.play();
    t.pause();
    // paused part-way into a step, like stopping mid-note
    engine.ctx.currentTime = 3.5;
    t.resumeStep = 8.4;
    t.startStep = 0;
    t.play();
    // the displayed position continues from where we paused — it must not rewind to the step boundary
    assert.equal(t.position(), 8.4);
    // the queue starts at the exact resumed position, on the step we are inside
    assert.equal(t.queue[0].step, 8.4);
    assert.equal(Math.floor(t.queue[0].step), 8);
  });
});

test('a part-way resume schedules the rest of the step and skips the notes behind the resume point', () => {
  // notes in step 12 (before and after the resume point) and in step 13
  const store = songStore([[12.25, 60], [12.75, 64], [13.5, 67]]);
  const engine = makeEngine();
  const t = new Transport(store, engine);
  t.resumeStep = 12.613; // mid-step: 12.25 is behind us, 12.75 and 13.5 are still ahead
  withPlaying(t, () => {
    t.play();
    const stepDur = t.stepDur;
    // the notes before the resume point are skipped, the ones after keep their exact offset
    const played = noteCalls(engine.calls);
    assert.ok(!played.some((c) => c[2] === 60), 'note behind the resume point is skipped');
    const at = (pitch) => played.find((c) => c[2] === pitch)?.[1];
    // first (partial) step starts 50 ms out; 12.75 sounds 0.137 steps into the song timeline from 12.613
    assert.ok(Math.abs(at(64) - (0.05 + (12.75 - 12.613) * stepDur)) < 1e-5, `12.75 at ${at(64)}`);
    // the next step starts after only the remainder of the partial step (0.387 steps), not a full one
    assert.ok(Math.abs(at(67) - (0.05 + (1 - 0.613) * stepDur + (13.5 - 13) * stepDur)) < 1e-5, `13.5 at ${at(67)}`);
    // the queue reports the exact resumed position, so the playhead continues smoothly from it
    assert.equal(t.queue[0].step, 12.613);
    assert.equal(t.queue[1].step, 13);
  });
});

test('seek while playing continues from the exact target', () => {
  const store = songStore([[15, 60]]);
  const engine = makeEngine();
  const t = new Transport(store, engine);
  withPlaying(t, () => {
    t.play();
    engine.ctx.currentTime = 1;
    t.seek(10.25);
    assert.equal(t.position(), 10.25); // held, not pulled back to step 10
    assert.equal(t.from, 10.25);
  });
});

test('song mode with nothing placed falls back to the edited pattern', () => {
  const store = songStore([[0, 60], [2, 64]]);
  store.project.mode = 'song'; // empty playlist: no clips anywhere
  const engine = makeEngine();
  const t = new Transport(store, engine);
  assert.equal(t.effectiveMode, 'pattern');
  withPlaying(t, () => {
    t.play();
    // the edited pattern is what plays, so it sounds
    assert.ok(noteAt(engine.calls, 60), 'the edited pattern plays');
    // and the transport runs like pattern mode: pattern length, wrapped pattern position
    assert.equal(t.lengthSteps, store.patternSteps(store.currentPattern));
    assert.ok(t.patternPosition() < store.patternSteps(store.currentPattern));
  });
  // with a clip placed it is a real song again
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 16 });
  store.emit('playlist');
  assert.equal(t.effectiveMode, 'song');
});

test('muting the last song clip leaves silence even when the rack has notes', () => {
  const store = songStore([[0, 60]]);
  store.project.mode = 'song';
  const clip = store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 16 });
  clip.mute = true;
  store.emit('playlist');
  const engine = makeEngine();
  const t = new Transport(store, engine);
  assert.equal(t.effectiveMode, 'song');
  withPlaying(t, () => {
    t.play();
    assert.equal(noteCalls(engine.calls).length, 0);
  });
  clip.mute = false;
  store.project.playlist.tracks[0].mute = true;
  withPlaying(t, () => {
    t.play();
    assert.equal(noteCalls(engine.calls).length, 0);
  });
});

test('loop recording still wraps when the song falls back to the pattern', () => {
  const store = songStore([[0, 60]]);
  store.project.mode = 'song';
  store.project.loop = { start: 16, end: 24 };
  const engine = makeEngine();
  const t = new Transport(store, engine);
  t.setLoop(true);
  const jumps = [];
  t.on('jump', (j) => jumps.push(j.step));
  withPlaying(t, () => {
    t.play();
    // drive the scheduler clock by hand through two full passes of the 8-step loop
    for (let i = 0; i < 24; i++) { engine.ctx.currentTime += t.stepDur; t._tick(); }
    assert.ok(jumps.includes(16), 'the loop wraps back to its start');
    assert.ok(t.position() < 24 + 1e-6, 'the position stays inside the loop');
  });
});

test('a seek at the pattern boundary does not wrap a fallback song back to 0', () => {
  // regression: the song wrap used the fallback's pattern length, so seek(16) with a 16-step pattern
  // started playback from step 0 and loop-recorded takes landed at the song start
  const store = songStore([[0, 60]]);
  store.project.mode = 'song'; // empty playlist
  const engine = makeEngine();
  const t = new Transport(store, engine);
  t.seek(16);
  withPlaying(t, () => {
    t.play();
    assert.equal(t.queue[0].step, 16, 'playback starts at the seek point, not step 0');
    assert.equal(t.position(), 16);
  });
  // the song wrap length stays the song's: the fallback pattern itself must not end the song
  assert.equal(t._songEnd, 0);
});

test('scheduleStep skips only the notes behind a part-way resume point', () => {
  const store = songStore([[12, 60], [12.5, 62], [12.9, 64], [13, 67]]);
  const engine = makeEngine();
  store.checkpoint = store.checkpoint || (() => {});
  scheduleStep(store, engine, 12, 0, 0.1, { from: 12.6 });
  const pitches = noteCalls(engine.calls).map((c) => c[2]);
  assert.deepEqual(pitches, [64]); // 12 and 12.5 are behind us, 13 belongs to the next step
});

test('song mode with a part-way resume keeps audio clips part-way in', () => {
  const store = new Store();
  store.project.mode = 'song';
  const engine = makeEngine();
  store.samples.set('s1', { buffer: { fake: true } });
  store.addClip({ type: 'audio', sampleId: 's1', track: 0, start: 8, len: 8 });
  store.emit('playlist');
  // resuming at 8.25: the clip that started at 8 continues 0.25 steps in (0.025 s at sd = 0.1)
  scheduleStep(store, engine, 8, 0, 0.1, { from: 8.25, first: true });
  assert.deepEqual(engine.calls.find((c) => c[0] === 'audio')?.slice(1), [0, 0.025, 0.775]);
});

test('clips that start between two steps play from their first note', () => {
  // regression: audio clips off the grid never started and pattern clips lost what came before the next step
  const store = songStore([[0, 60], [0.5, 62], [1, 64]]);
  store.project.mode = 'song';
  store.samples.set('s1', { buffer: { fake: true } });
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 2.5, len: 16 });
  store.addClip({ type: 'audio', sampleId: 's1', track: 1, start: 2.25, len: 4 });
  const engine = makeEngine();
  for (let step = 0; step < 6; step++) scheduleStep(store, engine, step, step * 0.1, 0.1, { first: step === 0 });
  assert.deepEqual(noteCalls(engine.calls).map((c) => [c[1], c[2]]), [[0.25, 60], [0.3, 62], [0.35, 64]]);
  assert.deepEqual(engine.calls.filter((c) => c[0] === 'audio'), [['audio', 0.225, 0, 0.4]]);
});

test('a clip that ends between two steps stops there', () => {
  const store = songStore([[2, 60], [2.75, 62]]);
  store.project.mode = 'song';
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 2.5 });
  const engine = makeEngine();
  for (let step = 0; step < 4; step++) scheduleStep(store, engine, step, step * 0.1, 0.1);
  assert.deepEqual(noteCalls(engine.calls).map((c) => c[2]), [60]);
});

test('a clip with an off-grid offset wraps inside a step without losing or repeating notes', () => {
  const store = songStore([[0, 60], [15.75, 62]]);
  for (const n of Object.values(store.currentPattern.notes).flat()) n.l = 0.25; // keeps the pattern one bar long
  store.project.mode = 'song';
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 16, offset: 15.5 });
  const engine = makeEngine();
  for (let step = 0; step < 16; step++) scheduleStep(store, engine, step, step * 0.1, 0.1);
  assert.deepEqual(noteCalls(engine.calls).map((c) => [c[1], c[2]]), [[0.05, 60], [0.025, 62]]);
});

test('song mode resumes part-way into a step too (no replayed notes, no playhead rewind)', () => {
  // regression: the song-mode wrap check dropped the part-way resume, so Play re-played the step from its start
  const store = songStore([[8.1, 60], [8.75, 62]]);
  store.project.mode = 'song';
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 16 });
  const engine = makeEngine();
  const t = new Transport(store, engine);
  const jumps = [];
  t.on('jump', (j) => jumps.push(j.step));
  t.resumeStep = 8.4;
  withPlaying(t, () => {
    t.play();
    assert.ok(!noteAt(engine.calls, 60), 'the note behind the resume point is not replayed');
    assert.ok(Math.abs(noteAt(engine.calls, 62)[1] - (0.05 + (8.75 - 8.4) * t.stepDur)) < 1e-5);
    assert.equal(t.queue[0].step, 8.4);
    assert.deepEqual(jumps, [8.4], 'loop recording places the take at the exact position');
  });
});

/** drive the scheduler by hand: `n` ticks of one step each */
function run(t, engine, n) {
  for (let i = 0; i < n; i++) { engine.ctx.currentTime += t.stepDur; t._tick(); }
}

test('a loop that does not start or end on a step wraps at its exact points', () => {
  // loop between markers on a fine grid: 4.5 .. 10.5
  const store = songStore([[4.25, 50], [4.5, 51], [10.25, 52], [10.5, 53], [10.75, 54]]);
  store.project.mode = 'song';
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 16 });
  store.project.loop = { start: 4.5, end: 10.5 };
  const engine = makeEngine();
  const t = new Transport(store, engine);
  t.setLoop(true);
  t.seek(9);
  withPlaying(t, () => {
    t.play();
    run(t, engine, 6);
    const sd = t.stepDur;
    const played = noteCalls(engine.calls).map((c) => c[2]);
    assert.ok(played.includes(52), 'inside the loop');
    assert.ok(!played.includes(53) && !played.includes(54), 'nothing at or past the loop end');
    assert.ok(!played.includes(50), 'nothing before the loop start');
    // the pass ends 1.5 steps after the start (9 → 10.5) and the loop start sounds right then
    assert.ok(Math.abs(noteAt(engine.calls, 51)[1] - (0.05 + 1.5 * sd)) < 1e-5);
    const wrap = t.queue.find((e) => e.step === 4.5);
    assert.ok(wrap && Math.abs(wrap.time - (0.05 + 1.5 * sd)) < 1e-9, 'the playhead continues from the exact loop start');
    assert.ok(t.queue.every((e, i) => i === 0 || e.time > t.queue[i - 1].time));
  });
});

test('a loop region without length does not trap playback', () => {
  const store = songStore([[0, 60]]);
  store.project.mode = 'song';
  store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 32 });
  store.project.loop = { start: 8, end: 8 }; // two markers on the same step
  const engine = makeEngine();
  const t = new Transport(store, engine);
  t.setLoop(true);
  t.seek(4);
  withPlaying(t, () => {
    t.play();
    run(t, engine, 10);
    assert.ok(t.position() > 12, `plays on through the song (at ${t.position()})`);
  });
});

test('a loop wrap stops audio clips that run past the loop end', () => {
  // regression: each pass started the clip again while the previous pass kept playing, stacking copies
  const store = new Store();
  store.project.mode = 'song';
  store.samples.set('s1', { buffer: { fake: true } });
  store.addClip({ type: 'audio', sampleId: 's1', track: 0, start: 0, len: 64 });
  store.project.loop = { start: 16, end: 24 };
  const engine = makeEngine();
  const cuts = [];
  engine.cutAudio = (time) => cuts.push(Math.round(time * 1e6) / 1e6);
  const t = new Transport(store, engine);
  t.setLoop(true);
  t.seek(16);
  withPlaying(t, () => {
    t.play();
    run(t, engine, 20);
    const starts = engine.calls.filter((c) => c[0] === 'audio').map((c) => c[1]);
    assert.ok(starts.length >= 2, 'each pass starts the clip at the loop start');
    // every pass after the first begins exactly where the one before it was cut
    assert.deepEqual(cuts, starts.slice(1));
  });
});

test('Engine.cutAudio fades out the audio segments still playing and leaves notes alone', async () => {
  const { Engine } = await import('../src/audio/engine.js');
  const log = [];
  const param = (name) => ({ cancelScheduledValues: (t) => log.push([name, 'cancel', t]), setTargetAtTime: (v, t) => log.push([name, 'target', v, t]) });
  const voice = (name, end, audio) => ({ audio, end, out: { gain: param(name) }, nodes: [{ stop: (t) => log.push([name, 'stop', t]) }] });
  const playing = voice('playing', 10, true);
  const done = voice('done', 1, true);
  const note = voice('note', 10, false);
  Engine.prototype.cutAudio.call({ voices: new Set([playing, done, note]) }, 2, 0.005);
  assert.deepEqual(log, [['playing', 'cancel', 2], ['playing', 'target', 0, 2], ['playing', 'stop', 2.01]]);
  assert.equal(playing.end, 2.01);
});

test('long patterns: every note fires exactly once, and in-place edits are heard on the next tick', () => {
  // the scheduler indexes notes by step; an index must never miss, repeat or outlive a note
  const spec = [];
  for (let i = 0; i < 600; i++) spec.push([(i * 37) % 512 + [0, 0.25, 1 / 3, 0.9][i % 4], 30 + (i % 60)]);
  const store = songStore(spec);
  const pat = store.currentPattern;
  pat.bars = 32;
  const notes = pat.notes[store.project.channels[0].id];
  for (const n of notes) n.l = 0.25;
  const engine = makeEngine();
  const lengths = new Map();
  for (let step = 0; step < 512; step++) scheduleStep(store, engine, step, step * 0.1, 0.1, { lengths });
  const fired = noteCalls(engine.calls).map((c) => `${c[1].toFixed(5)}:${c[2]}`).sort();
  assert.deepEqual(fired, notes.map((n) => `${(n.s * 0.1).toFixed(5)}:${n.p}`).sort());

  // a piano-roll drag moves notes in place without an event: the next tick (a new cache) must hear it
  engine.calls.length = 0;
  notes[0].s = 100.5;
  notes.push({ p: 99, s: 100.75, l: 0.25, v: 0.8 });
  scheduleStep(store, engine, 100, 0, 0.1, { lengths: new Map() });
  const at100 = noteCalls(engine.calls).map((c) => c[2]);
  assert.ok(at100.includes(notes[0].p) && at100.includes(99), `moved and added notes play (${at100})`);
});

test('near-boundary notes trigger only once across adjoining windows', () => {
  const spec = Array.from({ length: 15 }, (_, k) => [k + 1 - 1e-6, 60 + k]);
  const store = songStore(spec);
  const engine = makeEngine();
  const lengths = new Map();
  for (let step = 0; step < 16; step++) scheduleStep(store, engine, step, step, 1, { lengths });
  assert.deepEqual(noteCalls(engine.calls).map((c) => c[2]), spec.map(([, p]) => p));
});

test('stop, pause, seek and disarm finish held notes at the audible playhead', () => {
  for (const finish of [(t) => t.stop(), (t) => t.pause(), (t) => t.seek(12), (t) => t.setRecording(false), (t) => t.setRecordNotes(false)]) {
    const store = songStore();
    const engine = makeEngine();
    const t = new Transport(store, engine);
    const ch = store.selectedChannel;
    withPlaying(t, () => {
      t.setRecording(true);
      t.play();
      engine.ctx.currentTime = t.queue[0].time;
      t.recordNoteOn(ch, 60, 0.9);
      run(t, engine, 5);
      finish(t);
      assert.equal(store.currentPattern.notes[ch.id][0].l, 5, String(finish));
      assert.equal(t.openRecordNotes.size, 0);
    });
  }
});

test('recording measures elapsed beats through a short song loop, even after changing pattern', () => {
  const store = songStore();
  store.project.mode = 'song';
  const original = store.currentPattern;
  store.addClip({ pat: original.id, track: 0, start: 0, len: 16 });
  store.project.loop = { start: 2, end: 6 };
  const engine = makeEngine();
  const t = new Transport(store, engine);
  const ch = store.selectedChannel;
  withPlaying(t, () => {
    t.seek(5);
    t.setLoop(true);
    t.setRecording(true);
    t.play();
    engine.ctx.currentTime = t.queue[0].time;
    t.recordNoteOn(ch, 62, 1);
    store.addPattern('Elsewhere');
    run(t, engine, 7);
    t.recordNoteOff(ch, 62);
    assert.equal(original.notes[ch.id][0].s, 5);
    assert.equal(original.notes[ch.id][0].l, 7);
  });
});

test('two input sources can hold the same pitch independently while recording', () => {
  const store = songStore();
  const engine = makeEngine();
  const t = new Transport(store, engine);
  const ch = store.selectedChannel;
  withPlaying(t, () => {
    t.setRecording(true);
    t.play();
    engine.ctx.currentTime = t.queue[0].time;
    t.recordNoteOn(ch, 60, 0.8, 'keyboard');
    run(t, engine, 1);
    t.recordNoteOn(ch, 60, 0.8, 'midi');
    run(t, engine, 2);
    t.recordNoteOff(ch, 60, 'keyboard');
    run(t, engine, 2);
    t.recordNoteOff(ch, 60, 'midi');
    assert.deepEqual(store.currentPattern.notes[ch.id].map((n) => n.l), [3, 4]);
  });
});

test('a new project resets transport and recording while history preserves the playhead', () => {
  const store = songStore();
  const t = new Transport(store, makeEngine());
  t.seek(77);
  t.setLoop(true);
  t.setRecording(true);
  store.addPattern('P');
  store.undo();
  assert.equal(t.position(), 77);
  store.resetToDefault();
  assert.equal(t.position(), 0);
  assert.equal(t.startStep, 0);
  assert.equal(t.loopEnabled, false);
  assert.equal(t.recording, false);
});

test('a seek reports one jump and cancels any scheduled loop jumps', () => {
  const store = songStore();
  store.project.mode = 'song';
  const engine = makeEngine();
  const t = new Transport(store, engine);
  withPlaying(t, () => {
    t.play();
    const jumps = [];
    t.on('jump', (j) => jumps.push(j.step));
    t.seek(3.25);
    run(t, engine, 1);
    assert.deepEqual(jumps, [3.25]);
  });
});


test('piano roll, rack and recording follow the same active clip, offset and solo', () => {
  const store = songStore();
  const t = new Transport(store, makeEngine());
  const p = store.project, pat = store.currentPattern;
  p.mode = 'song';
  const a = { start: 32, len: 64, pat: pat.id, track: 0, offset: 11 };
  const b = { start: 48, len: 64, pat: pat.id, track: 1, offset: 7 };
  p.playlist.clips.push(a, b);
  t.resumeStep = 63.75;
  assert.deepEqual(t.patternPlayhead(), { pat, len: 16, pos: 10.75, ghost: false });
  p.playlist.tracks[0].mute = true;
  assert.equal(t.patternPlayhead().pos, 6.75);
  p.playlist.tracks[0].mute = false;
  p.playlist.tracks[1].solo = true;
  assert.equal(t.patternPlayhead().pos, 6.75);
  t.playing = t.recording = t.recordNotes = true;
  t.recordNoteOn(store.selectedChannel, 61, 0.25);
  assert.equal(pat.notes[store.selectedChannel.id][0].s, 6.75);
  t.recordNoteOff(store.selectedChannel, 61);
  t.resumeStep = 112;
  assert.deepEqual(t.patternPlayhead(), { pat, len: 16, pos: 7, ghost: true });
  t.recordNoteOn(store.selectedChannel, 60, 0.5);
  assert.equal(pat.notes[store.selectedChannel.id].length, 1);
  assert.notEqual(store.currentPattern, pat, 'outside both clips the performance has its own pattern');
  assert.equal(store.currentPattern.notes[store.selectedChannel.id][0].p, 60);
  assert.equal(p.playlist.clips.at(-1).start, 112);
  assert.ok(p.playlist.tracks[p.playlist.clips.at(-1).track].solo, 'the take can be heard with the other soloed track');
  t.recordNoteOff(store.selectedChannel, 60);
  store.selectPattern(pat.id);
  t.resumeStep = 2;
  assert.equal(t.patternPlayhead().pos, 9);
  b.mute = true;
  assert.deepEqual(t.patternPlayhead(), { pat, len: 16, pos: 2, ghost: true });
});


test('seeking from a pattern ruler chooses an audible song instance and keeps the same loop during a scrub', () => {
  const store = songStore(), t = new Transport(store, makeEngine());
  const p = store.project, pat = store.currentPattern;
  p.mode = 'song';
  const clip = { start: 100, len: 32, offset: 4.5, track: 1, pat: pat.id };
  p.playlist.clips.push({ ...clip, start: 4, mute: true }, clip);
  t.seek(112.5); // local step 1 of the middle repeat
  const anchor = t.position();
  for (const step of [0, 12, 15.75, 0.5]) {
    assert.equal(t.seekPattern(step, anchor), true);
    assert.equal(t.position(), 111.5 + step);
    assert.equal(t.patternPlayhead().pos, step);
  }
  clip.len = 3;
  assert.equal(t.seekPattern(7.5), false);
  assert.equal(t.position(), 112);
  assert.equal(t.seekPattern(5.25), true);
  assert.equal(t.position(), 100.75);
  clip.offset = 0.1;
  clip.len = 0.2;
  assert.equal(t.seekPattern(0.3), false); // floating point subtraction must not sneak past the open end
  clip.offset = 4;
  clip.len = 3;
  p.playlist.tracks[0].solo = true;
  assert.equal(t.seekPattern(5), false);
  p.mode = 'pattern';
  assert.equal(t.seekPattern(5), true);
  assert.equal(t.position(), 5);
});

test('ruler seek picks the closest repeat outside a clip, even in a very long arrangement', () => {
  const store = songStore(), t = new Transport(store, makeEngine());
  const p = store.project;
  p.mode = 'song';
  const c = { start: 0, len: 1e9, offset: 32, track: 0, pat: store.currentPattern.id };
  p.playlist.clips.push(c, { ...c, start: 1e9 + 150, len: 8 });
  assert.equal(t.seekPattern(5, 1e9 + 10), true);
  assert.equal(t.position(), 1e9 - 11);
  assert.equal(t.seekPattern(5, 1e9 + 149), true);
  assert.equal(t.position(), 1e9 + 155);
});
