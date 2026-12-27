import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './agent-fixture.mjs';
import { captureStart, captureSpan, captureSeek, takeRanges } from '../src/audio/takes.js';

function setup(t, { loop = false, from = 0, start = 2.25, end = 6.75 } = {}) {
  const { transport: tr, store, engine } = makeApp();
  t.after(() => tr.stop());
  const ch = store.selectedChannel;
  store.project.bpm = 120;
  store.project.mode = 'pattern';
  assert.equal(tr.setPunch(true), false);
  store.project.loop = { start, end };
  tr.setLoop(true);
  assert.equal(tr.setPunch(true), true);
  assert.equal(tr.loopEnabled, false);
  assert.equal(tr.mode, 'song');
  tr.setRecordAudio(true);
  tr.setRecording(true);
  if (loop) tr.setLoop(true);
  tr.seek(from);
  tr.play();
  const take = captureStart(tr);
  tr.on('recordSpan', (span) => captureSpan(take, span));
  tr.on('seek', (e) => captureSeek(take, e.time));
  function at(step) {
    engine.ctx.currentTime = 0.05 + step * 0.125;
    tr._tick();
  }
  const press = (pitch) => tr.recordNoteOn(ch, pitch, 0.9);
  const parts = () => {
    const seconds = Math.min(engine.ctx.currentTime, take.end ?? Infinity) - take.t0;
    const frames = Math.round(seconds * 48000);
    return frames <= 0 ? [] : takeRanges(frames, 48000, take.t0, take.step0, take.jumps);
  };
  return { store, tr, take, ch, at, press, parts };
}

test('punch records only the selected audio frames and MIDI notes, including fractional cut points', (t) => {
  const { at, press, store, take, parts, tr, ch } = setup(t);
  assert.equal(take.t0, Infinity);
  tr.recordGrid = () => 1;
  at(1);
  press(60);
  assert.equal(store.undoStack.length, 0);
  at(2.25);
  assert.equal(tr.punching, true);
  assert.equal(take.t0, 0.05 + 0.125 * 2.25);
  press(61);
  at(6.6);
  press(63);
  assert.equal(tr.playing, true, 'never stop early because the final beat is queued');
  at(7);
  assert.equal(tr.playing, false);
  assert.equal(tr.position(), 0);
  assert.ok(tr.recording);
  assert.deepEqual(parts().map(({ step, from, to }) => [step, from, to]), [[2.25, 0, 27000]]);
  const [clip] = store.project.playlist.clips;
  assert.equal(clip.len, 4.5);
  assert.equal(clip.start, 2.25);
  const notes = store.currentPattern.notes[ch.id];
  assert.deepEqual(notes.map((n) => n.p), [61, 63]);
  for (const n of notes) assert.ok(n.s >= 0 && n.l > 0 && n.s + n.l <= 4.5);
  assert.equal(notes[0].l, 4.5);
});

test('an earlier start plays the backing track once, then loop punch repeats just the selected audio', (t) => {
  const { tr, parts, at } = setup(t, { loop: true, start: 2, end: 4 });
  at(6.5);
  assert.ok(tr.playing);
  assert.deepEqual(parts().map(({ step, from, to, mute }) => [step, from, to, mute]), [
    [2, 0, 12000, true], [2, 12000, 24000, true], [2, 24000, 27000, false],
  ]);
});

test('punch starts inside the selection or returns to its left edge after a later start', (t) => {
  const inside = setup(t, { from: 5 });
  inside.at(2);
  assert.deepEqual(inside.parts().map((p) => [p.step, p.to]), [[5, 10500]]);
  const after = setup(t, { from: 10 });
  after.at(5);
  assert.deepEqual(after.parts().map((p) => [p.step, p.to]), [[2.25, 27000]]);
  assert.equal(after.tr.position(), 10);
});

test('seeking before and after punch-in discards abandoned starts and the new lead-in', (t) => {
  const { tr, at, take, parts } = setup(t, { start: 4, end: 10 });
  at(3.5);
  assert.ok(Number.isFinite(take.t0));
  tr.seek(2);
  assert.equal(take.t0, Infinity);
  at(6.5);
  tr.seek(3);
  at(10);
  tr.stop();
  const passages = parts();
  assert.equal(passages.length, 2);
  assert.deepEqual(passages.map((p) => [p.step, p.to - p.from, p.mute]), [[4, 4560, false], [4, 13560, false]]);
});

test('moving the range prepares the next pass, clearing it stops punch without widening the recording', (t) => {
  const { store, tr, at, parts } = setup(t);
  store.project.loop = { start: 10, end: 14 };
  store.emit('loop');
  at(7);
  assert.deepEqual(parts().map((p) => [p.step, p.to]), [[2.25, 27000]]);
  tr.play();
  assert.equal(tr.punchRange.start, 10);
  store.project.loop = null;
  store.emit('loop');
  assert.equal(tr.playing, false);
  assert.equal(tr.punch, false);
});

test('disabling Loop after the fractional out-point was scheduled drains just that pass', (t) => {
  const { tr, at, parts } = setup(t, { start: 0, end: 2.5, loop: true });
  at(1.2);
  assert.equal(tr.queue.at(-1).to, 2.5);
  tr.setLoop(false);
  at(2);
  assert.ok(tr.queue.every((q) => q.to > q.step));
  assert.ok(tr.playing);
  at(3);
  assert.equal(tr.playing, false);
  assert.equal(parts()[0].to, 15000);
});
