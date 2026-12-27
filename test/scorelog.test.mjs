import test from 'node:test';
import assert from 'node:assert/strict';
import { createInput } from '../src/input.js';
import { ScoreLog, recentNotes, scoreNotes, recoverNotes } from '../src/scorelog.js';
import { Store } from '../src/state.js';
import { makeApp } from './agent-fixture.mjs';

test('recover played pitches and pedal lengths without recording device identities or dirtying a project', () => {
  const app = makeApp();
  const { store } = app;
  const input = createInput(app);
  const log = input.scoreLog;
  const before = store.serialize();
  let t = 0;
  log.clock = () => t;
  const source = 'midi:private device:3';
  const cancel = input.captureMidi(() => true);
  input.noteOn('ignored', 77, 1, source);
  cancel();
  input.noteOn('first', 60, 0.9, source);
  input.setSustain(true, source);
  t = 125;
  input.noteOff('first');
  t = 250;
  input.noteOn('first', 60, 0.3, source);
  const held = log.snapshot();
  t = 375;
  input.setSustain(false, source);
  t = 500;
  input.noteOff('first');
  const take = log.snapshot();
  assert.deepEqual(take.notes.map((n) => [n.p, n.v, n.start, n.end]), [[60, 0.9, 0, 375], [60, 0.3, 250, 500]]);
  assert.equal(held.notes[0].end, 250);
  assert.equal(held.notes[1].end, 250);
  assert.doesNotMatch(JSON.stringify(take), /first|private|midi|ignored/);
  assert.equal(store.serialize(), before);
  assert.deepEqual([store.dirty, store.undoStack.length], [false, 0]);
  store.resetToDefault();
  assert.equal(log.snapshot().notes.length, 0);
});

test('phrases respect overlapping holds, window boundaries, clear and disabling', () => {
  const store = new Store();
  let t = 0;
  const log = new ScoreLog(store, () => t);
  function add(start, seconds) {
    t = start * 1000;
    const e = log.press(1, 60, 1);
    if (e) e.end = t + seconds * 1000;
  }
  add(0, 12);
  add(2, 1);
  add(14, 1);
  add(19, 1);
  t = 134000;
  const take = log.snapshot();
  assert.deepEqual(take.phrases.map((p) => [p.from, p.to]), [[0, 3], [3, 4]]);
  assert.equal(recentNotes(take, 'phrase-0').length, 3);
  assert.equal(recentNotes(take, 'phrase-1')[0].start, 19000);
  assert.equal(recentNotes(take, '2').length, 2);
  assert.equal(recentNotes(take, '5').length, 4);
  t = 1800001;
  assert.equal(log.snapshot().notes.length, 3);
  log.clear();
  assert.equal(log.snapshot().notes.length, 0);
  log.setEnabled(false);
  add(1900, 1);
  log.setEnabled(true);
  assert.equal(log.snapshot().notes.length, 0);
});

test('a removed channel cannot leak into one which reuses its ID after undo', () => {
  const store = new Store();
  const log = new ScoreLog(store);
  const ch = store.addChannel({ type: 'synth', name: 'A' });
  log.press(ch.id, 75, 0.4);
  log.press(1, 48, 0.9);
  store.undo();
  const replacement = store.addChannel({ type: 'synth', name: 'B' });
  assert.equal(ch.id, replacement.id);
  assert.deepEqual(log.snapshot().notes.map((n) => n.channel), [1]);
  store.removeChannel(1);
  assert.deepEqual(log.snapshot().notes, []);
});

test('bounded log keeps the latest 50,000 events under sustained input', () => {
  let now = 0;
  const log = new ScoreLog(new Store(), () => now);
  for (; now < 55000; now++) log.release(log.press(1, 40, 1));
  const take = log.snapshot();
  assert.equal(take.notes.length, 50000);
  assert.equal(take.notes[0].start, 5000);
  assert.equal(take.notes.at(-1).start, 54999);
});

test('recovery preserves channel timing, supports a new pattern, layers or appends and undoes in one step', () => {
  const store = new Store();
  store.project.timeSig = [3, 4];
  const original = store.currentPattern;
  store.addNote(original, 1, { p: 60, v: 0.5, s: 1, l: 2 });
  const events = [{ start: 4000, end: 4250, channel: 2, p: 61, v: 0.7 }, { start: 4200, end: 4375, channel: 1, p: 64, v: 0.4 }];
  const notes = scoreNotes(events, 120);
  assert.deepEqual(notes.map((n) => [n.s, n.l]), [[0, 2], [1.6, 1.4]]);
  const shifted = scoreNotes(events, 120, 'shift', 1);
  assert.deepEqual(shifted.map((n) => [n.s, n.l]), [[0, 2], [2, 1.4]]);
  const text = store.snapshot();
  for (const destination of ['new', 'append', 'merge']) {
    const { pattern, selection } = recoverNotes(store, notes, destination);
    assert.equal(pattern.id === original.id, destination !== 'new');
    assert.equal(pattern.notes[2][0].s, destination === 'append' ? 12 : 0);
    assert.equal(selection[0], pattern.notes[1].at(-1));
    assert.equal(selection[0].s, destination === 'append' ? 13.6 : 1.6);
    assert.equal(store.currentPattern, pattern);
    assert.equal(store.undoStack.length, 1);
    assert.equal(pattern.notes[1].length, destination === 'new' ? 1 : 2);
    store.undo();
    assert.equal(store.snapshot(), text);
  }
  assert.throws(() => recoverNotes(store, [], 'new'), /passage/);
  assert.throws(() => recoverNotes(store, [{ channel: 800 }], 'new'), /removed/);
  assert.equal(store.snapshot(), text);
});
