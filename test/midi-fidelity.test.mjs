import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { buildMidi } from '../src/midifile.js';
import { parseMidi, importMidiClip, pianoMidiNotes } from '../src/midiimport.js';
import { addMarker } from '../src/playlistops.js';
import { valueToNorm } from '../src/automation.js';

const header = [77, 84, 104, 100, 0, 0, 0, 6];
const end = [0, 255, 47, 0];
const file = (...tracks) => Uint8Array.from([...header, 0, 1, 0, tracks.length, 0, 96,
  ...tracks.flatMap((t) => [77, 84, 114, 107, 0, 0, 0, t.length, ...t])]);

test('SMF chunks are isolated even if an event stops in the middle', () => {
  const midi = parseMidi(file([0, 0x90, 60], [0, 0x90, 67, 100, 24, 0x80, 67, 0, ...end]));
  assert.equal(midi.tracks[0].notes.length, 0);
  assert.equal(midi.tracks[1].notes[0].dur, 24);
  assert.throws(() => parseMidi(Uint8Array.from([...header, 0, 1])), /header/i);
  assert.throws(() => parseMidi(Uint8Array.from([...header, 0, 2, 0, 1, 0, 96])), /format.*2|type.*2/i);
});

test('meta and system-exclusive events both cancel running status', () => {
  for (const event of [[0xff, 1, 0], [0xf0, 1, 0xf7]]) {
    const midi = parseMidi(file([0, 0x90, 60, 100, 12, ...event, 12, 64, 100, ...end]));
    assert.deepEqual(midi.tracks[0].notes.map((n) => n.key), [60]);
  }
});

test('RIFF RMID reads little-endian lengths and skips padding before the data chunk', () => {
  const body = file([0, 0x90, 60, 100, 24, 0x80, 60, 0, ...end]);
  const id = (s) => [...s].map((c) => c.charCodeAt(0));
  const size = (n) => [n & 255, n >>> 8, 0, 0];
  const chunks = [...id('RMIDJUNK'), ...size(3), 4, 5, 6, 0, ...id('data'), ...size(body.length), ...body];
  const midi = parseMidi(Uint8Array.from([...id('RIFF'), ...size(chunks.length), ...chunks]));
  assert.equal(midi.tracks[0].notes[0].dur, 24);
});

test('sustain and channel panic affect only the right notes', () => {
  const midi = parseMidi(file([
    0, 0x90, 60, 100, 0, 0x91, 60, 100, 0, 0xb0, 64, 127,
    12, 0x80, 60, 0, 0, 0x81, 60, 0,
    12, 0x90, 60, 90, 12, 0xb0, 64, 0, 12, 0xb0, 123, 0,
    0, 0x90, 64, 90, 0, 0xb0, 64, 127, 12, 0x80, 64, 0, 12, 0xb0, 120, 0,
    24, 0xff, 47, 0,
  ]));
  assert.deepEqual(midi.tracks[0].notes.map((n) => n.dur), [36, 12, 24, 24]);
});

test('program changes create separate instruments without stealing notes already playing', () => {
  const midi = parseMidi(file([0, 0xc0, 4, 0, 0x90, 60, 100, 12, 0xc0, 17, 0, 0x90, 65, 80, 12, 0x80, 60, 0, 12, 0x80, 65, 0, ...end]));
  const s = new Store();
  const pat = importMidiClip(s, midi);
  const assigned = s.project.channels.filter((ch) => pat.notes[ch.id]?.length);
  assert.deepEqual(assigned.map((c) => [c.program, pat.notes[c.id][0].p, pat.notes[c.id][0].l]), [[4, 60, 1], [17, 65, 1]]);
});

test('export and reimport preserve Unicode song markers and empty trailing bars at the drop position', () => {
  const s = new Store();
  const [ch] = s.project.channels;
  s.toggleStep(s.currentPattern, ch.id, 0, true);
  s.currentPattern.bars = 4;
  s.addClip({ track: 1, pat: s.currentPattern.id, start: 0, len: 64 });
  addMarker(s, 8.5, 'Versé 🎷');
  addMarker(s, 48, 'Coda');
  const midi = parseMidi(buildMidi(s, { song: true }));
  const target = new Store();
  const pat = importMidiClip(target, midi, { start: 16 });
  assert.equal(pat.bars, 4);
  assert.deepEqual(target.project.markers.map((m) => [m.step, m.name]), [[24.5, 'Versé 🎷'], [64, 'Coda']]);
  assert.deepEqual(parseMidi(buildMidi(s, { song: false })).markers, []);
  target.undo();
  assert.equal(target.project.markers.length, 0);
});

test('MIDI follows channel solo and mute, swing, and the tail of a sustained note across a clip edge', () => {
  const s = new Store();
  s.project.swing = 0.5;
  const [a, b, c] = s.project.channels;
  for (const ch of [a, b, c]) s.addNote(s.currentPattern, ch.id, { p: 60, s: 1, l: 4, v: 1 });
  a.solo = b.solo = true;
  b.mute = true;
  s.addClip({ track: 0, pat: s.currentPattern.id, start: 2, len: 2 });
  for (const song of [true, false]) {
    const { tracks } = parseMidi(buildMidi(s, { song }));
    assert.equal(tracks.length, 2);
    assert.deepEqual(tracks[1].notes.map((n) => [n.tick, n.dur]), [[song ? 78 : 30, 96]]);
  }
});

test('tempo changes at the end of an automation clip and markers at the same tick are kept', () => {
  const s = new Store();
  const target = { kind: 'tempo' };
  s.project.bpm = 120;
  const a = s.addAutomation({ target, name: 'Tempo', len: 4, value: valueToNorm(s, target, 120) });
  a.points[0].curve = 'hold';
  a.points[1].y = valueToNorm(s, target, 80);
  s.addClip({ type: 'auto', autoId: a.id, track: 1, start: 0, len: 4 });
  addMarker(s, 4, 'Down');
  const midi = parseMidi(buildMidi(s, { song: true }));
  assert.deepEqual(midi.tempos.map((t) => [t.tick, Math.round(60000000 / t.us)]), [[0, 120], [96, 80]]);
  assert.deepEqual(midi.markers, [{ tick: 96, name: 'Down' }]);
});

test('an explicit import limit never silently discards part of the file', () => {
  const s = new Store();
  const midi = parseMidi(file([0, 0x90, 60, 100, 0, 0x91, 60, 100, 24, 0xff, 47, 0]));
  const before = JSON.stringify(s.project);
  assert.throws(() => importMidiClip(s, midi, { maxChannels: 1 }), /2.*channels/i);
  assert.equal(JSON.stringify(s.project), before);
});

test('sparse arrangements use valid MIDI deltas and skip completely trimmed loops', () => {
  const s = new Store();
  s.toggleStep(s.currentPattern, s.project.channels[0].id, 0, true);
  const position = 100000000;
  const target = { kind: 'tempo' };
  const a = s.addAutomation({ target, name: 'Tempo', len: 4, value: valueToNorm(s, target, 96) });
  s.addClip({ type: 'auto', autoId: a.id, track: 1, start: position, len: 4 });
  s.addClip({ track: 0, pat: s.currentPattern.id, start: position, len: 4, offset: position * 8 });
  const midi = parseMidi(buildMidi(s, { song: true }));
  assert.equal(midi.tempos[1].tick, position * 24);
  assert.equal(midi.tracks[1].notes[0].tick, position * 24);
  assert.equal(midi.tracks[0].end, (position + 4) * 24);
});

test('one-tick grace notes at minimum velocity survive a round trip', () => {
  const s = new Store();
  const tr = [0, 0x90, 60, 1, 1, 0x80, 60, 0, ...end];
  importMidiClip(s, parseMidi(file(tr)));
  const [n] = parseMidi(buildMidi(s, { song: true })).tracks[1].notes;
  assert.deepEqual([n.key, n.dur, n.vel], [60, 1, 1]);
});

test('colliding duplicate attacks export once with the loudest velocity and longest release', () => {
  const s = new Store();
  const ch = s.project.channels[0];
  for (const [v, l] of [[1, 1], [0.5, 2]]) s.addNote(s.currentPattern, ch.id, { p: 60, s: 0, l, v });
  const track = parseMidi(buildMidi(s, { song: false })).tracks[1];
  assert.deepEqual(track.notes.map((n) => [n.tick, n.dur, n.vel]), [[0, 48, 127]]);
});

test('piano drops retain minimum velocities, sub-step timing and trailing rests at an offset', () => {
  const midi = parseMidi(file([1, 0x90, 50, 1, 1, 0x80, 50, 0, 94, 0xff, 47, 0]));
  const { notes, bars } = pianoMidiNotes(midi, { start: 10, barSteps: 12 });
  assert.deepEqual(notes, [{ p: 50, s: 10 + 1 / 24, l: 1 / 24, v: 1 / 127 }]);
  assert.equal(bars, 2);
  assert.throws(() => pianoMidiNotes(midi, { start: 2 ** 31 - 2 }), /timeline/);
  assert.throws(() => pianoMidiNotes(midi, { existing: 1000000 }), /million/);
  assert.throws(() => pianoMidiNotes(parseMidi(file(end))), /no notes/);
});

test('piano drops prefer the matching part for a kit and still accept single-part files', () => {
  const drum = [0, 0x99, 37, 100, 12, 0x89, 37, 0, ...end];
  const piano = [0, 0x90, 64, 110, 24, 0x80, 64, 0, ...end];
  const pitches = (bytes, kit) => pianoMidiNotes(parseMidi(bytes), { kit }).notes.map((n) => n.p);
  assert.deepEqual(pitches(file(drum, piano), true), [37]);
  assert.deepEqual(pitches(file(drum, piano), false), [64]);
  assert.deepEqual(pitches(file(drum), false), [37]);
  assert.deepEqual(pitches(file(piano), true), [64]);
});
