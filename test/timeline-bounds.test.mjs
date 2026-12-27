import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { arpeggiate, chop } from '../src/notetools.js';
import { makeApp, callFails } from './agent-fixture.mjs';

test('invalid times leave the previous session open even for finite numbers too large to advance one step', () => {
  const s = new Store();
  const before = s.snapshot();
  const session = s.session;
  for (const edit of [
    (p) => { p.playlist.clips = [{ type: 'audio', start: 2 ** 54, len: 32, track: 0 }]; },
    (p) => { p.playlist.clips = [{ start: 16, len: 1e300, offset: 8, track: 0 }]; },
    (p) => { p.patterns[0].notes[p.channels[0].id] = [{ p: 60, s: 0, l: 1e31, v: 1 }]; },
    (p) => { p.patterns[0].bars = 1e15; },
    (p) => { p.loop = { start: 2 ** 54, end: 2 ** 55 }; },
    (p) => { p.markers = [{ name: 'Far', step: 1e34 }]; },
  ]) {
    const p = JSON.parse(before);
    edit(p);
    assert.throws(() => s.load(JSON.stringify(p)), /range|steps/i);
    assert.equal(s.session, session);
    assert.equal(s.snapshot(), before);
  }
});

test('unrepresentable seek and note requests leave the project, transport and undo history intact', async () => {
  const app = makeApp();
  const before = app.store.snapshot();
  for (const [name, args] of [
    ['transport', { action: 'seek', step: 1e30 }],
    ['transport', { action: 'seek', bar: 1e29 }],
    ['add_notes', { channel: app.store.selectedChannel.id, notes: [{ pitch: 60, start: 1e31, length: 1 }] }],
    ['create_automation', { target: { kind: 'tempo' }, start: 0, length: 3e25 }],
  ]) {
    assert.match(await callFails(app, name, args), /range|steps|at most/i);
    assert.equal(app.store.snapshot(), before);
    assert.equal(app.store.undoStack.length, 0);
    assert.equal(app.transport.position(), 0);
  }
});

test('a bad tempo cannot strand the playhead in a non-advancing scheduling loop', () => {
  const { transport } = makeApp();
  const bpm = transport.bpm;
  assert.throws(() => transport.setBpm(NaN), /tempo/i);
  assert.equal(transport.bpm, bpm);
  assert.throws(() => transport.seek(Infinity), /range|step/i);
  assert.equal(transport.position(), 0);
});

test('large musical transformations reject excessive output before allocating millions of notes', () => {
  const list = [{ p: 60, s: 10000, l: 1e8, v: 0.8 }];
  assert.throws(() => arpeggiate(list, { rate: 0.125 }), /notes/i);
  assert.throws(() => chop(list, 0.125), /notes/i);
  assert.throws(() => chop(list, 0), /size/i);
  assert.throws(() => arpeggiate(list, { rate: 0 }), /rate/i);
});
