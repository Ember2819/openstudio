import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPads, makeLayer, makePads, padLayers, padName, padNumber, patchPad, spreadLayers } from '../src/audio/pads.js';
import { renderPlan } from '../src/audio/render-plan.js';
import { Store } from '../src/state.js';
import { buildMidi } from '../src/midifile.js';
import { parseMidi } from '../src/midiimport.js';
import { pitchedChannel } from '../src/notescale.js';
import { makeApp } from './agent-fixture.mjs';

test('the first bank follows the drum layout, the second can receive drops, and unused pads stay silent', () => {
  const store = new Store();
  const pads = checkPads(store, makePads());
  assert.equal(pads.length, 32);
  assert.equal(padNumber(0), 'A1');
  assert.equal(padNumber(31), 'B16');
  assert.equal(pads[0].key, 36);
  assert.equal(pads[0].layers[0].voice, 'kick');
  assert.equal(pads[6].cut, pads[10].cutBy);
  assert.equal(pads[6].key, 42);
  assert.equal(pads[10].key, 46);
  assert.ok(pads.slice(16).every((p) => padLayers(p, 1).length === 0));
  assert.equal(padName(store, pads[10]), 'Open hat');
  assert.equal(padLayers(pads[0], 0).length, 0);
});

test('separate velocity bands cover each MIDI strike exactly once and gaps stay silent', () => {
  for (const count of [1, 2, 3, 7, 32]) {
    const pad = makePads(true)[0];
    pad.layers = spreadLayers(Array.from({ length: count }, (_, i) => makeLayer({ sampleId: i + 1 })));
    for (let v = 1; v <= 127; v++) assert.equal(padLayers(pad, v / 127).length, 1);
    assert.equal(pad.layers[0].min, 1);
    assert.equal(pad.layers.at(-1).max, 127);
    pad.layers[0].min = 2;
    assert.deepEqual(padLayers(pad, 1 / 127), []);
  }
});

test('stack, round robin and random avoid collapsing velocity layers into the wrong voice', () => {
  const pad = makePads(true)[0];
  pad.layers = [1, 2, 3].map((sampleId) => makeLayer({ sampleId, max: sampleId === 3 ? 127 : 63 }));
  const history = new WeakMap();
  const play = (v) => padLayers(pad, v, history, () => 0).map((z) => z.sampleId);
  assert.deepEqual(play(0.1), [1, 2, 3]);
  assert.deepEqual(play(1), [3]);
  pad.mode = 'cycle';
  assert.deepEqual([0.1, 1, 0.2, 0.3, 0.4].flatMap(play), [1, 3, 2, 3, 1]);
  pad.mode = 'random';
  const random = Array.from({ length: 12 }, () => play(0.25)[0]);
  assert.ok(random.every((v, i) => v !== random[i - 1]));
});

test('swapping assigned keys keeps both pads accessible and step input follows the new kick key', () => {
  const s = new Store();
  const ch = s.addChannel({ type: 'pads', name: 'Kit' });
  s.setPads(ch.id, patchPad(s, ch.pads, 0, { key: 61, tune: -4 }));
  assert.equal(ch.rootPitch, 61);
  assert.equal(ch.pads[25].key, 36);
  assert.equal(pitchedChannel(ch), false);
  s.paintSteps(s.currentPattern, ch.id, 0, 0, true);
  s.addNote(s.currentPattern, ch.id, { s: 2, p: 46, l: 0.25, v: 0.5 });
  const notes = parseMidi(buildMidi(s, { song: false })).tracks.flatMap((t) => t.notes);
  assert.deepEqual(notes.map((n) => [n.ch, n.key]), [[9, 61], [9, 46]]);
});

test('pad edits and their samples are one undo step, round-trip through projects and clone independently', () => {
  const s = new Store();
  const ch = s.addChannel({ type: 'pads', name: 'Kit', emptyPads: true });
  let id;
  s.transaction(() => {
    id = s.addSample('Stick.wav', new Uint8Array([2, 5, 7, 11]).buffer);
    s.setPads(ch.id, patchPad(s, ch.pads, 31, { mixer: 7, layers: [makeLayer({ sampleId: id, start: 0.25, reverse: true })] }));
  });
  assert.equal(ch.rootPitch, 67);
  assert.equal(padName(s, ch.pads[31]), 'Stick');
  const saved = s.serialize();
  s.undo();
  assert.equal(s.channel(ch.id).pads[31].layers.length, 0);
  assert.equal(s.samples.size, 0);
  s.redo();
  assert.equal(s.serialize(), saved);
  const other = new Store();
  other.load(saved);
  assert.deepEqual(other.channel(ch.id).pads, ch.pads);
  const copy = other.cloneChannel(ch.id);
  copy.pads[31].layers[0].gain = 0.2;
  assert.equal(other.channel(ch.id).pads[31].layers[0].gain, 1);
  assert.equal(other.samples.size, 1);
});

test('invalid maps fail without replacing the current project or introducing broken assignments', () => {
  const s = new Store();
  const ch = s.addChannel({ type: 'pads', name: 'Kit' });
  const before = s.serialize();
  for (const changes of [
    { gain: 3 }, { pan: NaN }, { mode: 'missing' }, { key: 128 }, { cutBy: 33 }, { mixer: 501 },
    { layers: [makeLayer({ sampleId: 777 })] }, { layers: [makeLayer({ voice: 'kick', min: 45, max: 30 })] },
    { layers: [makeLayer({ voice: 'unknown' })] }, { layers: [makeLayer({ sampleId: 1, voice: 'kick' })] },
    { layers: [makeLayer({ voice: 'hat', start: 1, end: 1 })] },
  ]) assert.throws(() => patchPad(s, ch.pads, 3, changes), /Pad A4/);
  const project = JSON.parse(before);
  project.channels.at(-1).pads[2].key = 36;
  assert.throws(() => s.load(JSON.stringify(project)), /another pad/);
  assert.equal(s.serialize(), before);
});

test('pad outputs reserve their inserts, feed buses and stem exports, and load audible samples', () => {
  const { store: s, actions } = makeApp();
  const ch = s.addChannel({ type: 'pads', name: 'Kit', mixer: 9 });
  const id = s.addSample('Hit.wav', new ArrayBuffer(4));
  const unused = s.addSample('Muted.wav', new ArrayBuffer(4));
  s.setPads(ch.id, patchPad(s, ch.pads, 1, { mixer: 5, layers: [makeLayer({ sampleId: id })], solo: true }));
  s.setPads(ch.id, patchPad(s, ch.pads, 2, { layers: [makeLayer({ sampleId: unused })] }));
  s.project.mixer[5].sends[12] = 0.4;
  s.paintSteps(s.currentPattern, ch.id, 0, 1, true);
  const plan = renderPlan(s, 0, 1);
  assert.deepEqual(plan.samples, new Set([id]));
  assert.deepEqual(plan.tracks, new Set([0, 9, 5, 12]));
  assert.equal(actions.stemTracks().includes(5), true);
  assert.equal(s.usedMixerTracks().has(5), true);
  assert.equal(s.freeMixerTrack(), 6);
});
