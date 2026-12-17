import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { buildMidi } from '../src/midifile.js';
import { parseMidi, importMidi } from '../src/midiimport.js';
import { valueToNorm, normToValue } from '../src/automation.js';
import { TempoMap } from '../src/tempo.js';

test('a project exported to MIDI imports back with the same notes and tempo', () => {
  const src = new Store();
  src.project.bpm = 97;
  src.project.name = 'Café ünïcode';
  const keys = src._addChannel({ name: 'Piano', type: 'sf', bank: 0, program: 4 });
  const pat = src.currentPattern;
  pat.notes[keys.id] = [{ p: 60, s: 0, l: 2, v: 0.5 }, { p: 64, s: 4, l: 1.5, v: 1 }];
  pat.notes[src.project.channels[0].id] = [{ p: 60, s: 8, l: 1, v: 0.8 }]; // kick (fixed key 36)

  const midi = parseMidi(buildMidi(src, { song: false }));
  assert.equal(midi.tempo, Math.round(60000000 / 97));
  assert.equal(midi.tracks[0].name, 'Café ünïcode');

  const dst = new Store();
  const before = dst.project.channels.length;
  const imported = importMidi(dst, midi, { name: 'Imported' });
  assert.equal(dst.project.bpm, 97);
  assert.equal(dst.project.channels.length, before + 2);
  const piano = dst.project.channels.find((c) => c.name === 'Piano');
  assert.equal(piano.program, 4);
  assert.deepEqual(imported.notes[piano.id].map((n) => [n.p, n.s, n.l]), [[60, 0, 2], [64, 4, 1.5]]);
  const drums = dst.project.channels.find((c) => c.bank === 128 && c.fixedKey == null);
  assert.ok(drums, 'channel 10 becomes a drum kit');
  assert.deepEqual(imported.notes[drums.id].map((n) => [n.p, n.s]), [[36, 8]]);
});

test('running status, note-on velocity 0 and overlapping notes are handled', () => {
  const bytes = [
    ...'MThd'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    ...'MTrk'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 20,
    0x00, 0x90, 60, 100, // on
    0x18, 60, 90, // running status: second on, same key (overlap)
    0x18, 60, 0, // off (velocity 0) closes the first
    0x18, 0x80, 60, 0, // off closes the second
    0x00, 0xff, 0x2f, 0x00,
  ];
  const midi = parseMidi(new Uint8Array(bytes));
  const [a, b] = midi.tracks[0].notes;
  assert.deepEqual([a.tick, a.dur, b.tick, b.dur], [0, 48, 24, 48]);
});

test('files without notes are rejected', () => {
  const bytes = [...'MThd'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 6, 0, 0, 0, 0, 0, 96]);
  assert.throws(() => importMidi(new Store(), parseMidi(new Uint8Array(bytes))), /no notes/);
});

test('mid-file tempo changes become a tempo automation clip', () => {
  const src = new Store();
  src.project.bpm = 120;
  const keys = src.addChannel({ type: 'sf', name: 'Keys', bank: 0, program: 0 });
  src.addNote(src.currentPattern, keys.id, { p: 60, s: 0, l: 16, v: 0.8 });
  src.addClip({ type: 'pattern', pat: src.currentPattern.id, track: 0, start: 0, len: 16 });
  const target = { kind: 'tempo' };
  const auto = src.addAutomation({ name: 'Tempo', target, value: valueToNorm(src, target, 120), len: 16 });
  src.addClip({ type: 'auto', autoId: auto.id, track: 1, start: 0, len: 16 });
  auto.points = [
    { x: 0, y: valueToNorm(src, target, 120), curve: 'hold' },
    { x: 8, y: valueToNorm(src, target, 120), curve: 'hold' },
    { x: 8, y: valueToNorm(src, target, 80) },
    { x: 16, y: valueToNorm(src, target, 80) },
  ];

  const midi = parseMidi(buildMidi(src, { song: true }));
  const dst = new Store();
  const pat = importMidi(dst, midi, { name: 'Tempoed' });
  assert.equal(dst.project.bpm, 120);
  const clip = dst.project.playlist.clips.find((c) => c.type === 'auto' && dst.automation(c.autoId)?.target?.kind === 'tempo');
  assert.ok(clip, 'the tempo changes are kept as a tempo automation clip');
  assert.deepEqual(dst.automation(clip.autoId).points.map((p) => [p.x, Math.round(normToValue(dst, { kind: 'tempo' }, p.y))]), [[0, 120], [8, 80]]);
  dst.project.mode = 'song';
  const map = new TempoMap(dst);
  assert.equal(Math.round(map.bpm(0)), 120);
  assert.equal(Math.round(map.bpm(7)), 120);
  assert.equal(Math.round(map.bpm(8)), 80);
  assert.equal(pat.bars, Math.ceil(16 / 16)); // the notes still fit the pattern
});

test('a single-tempo file still only sets the project tempo (no automation clip)', () => {
  const bytes = [
    ...'MThd'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    ...'MTrk'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 19,
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // 500000 µs: 120 BPM
    0x00, 0x90, 60, 100,
    0x18, 0x80, 60, 0,
    0x00, 0xff, 0x2f, 0x00,
  ];
  const dst = new Store();
  importMidi(dst, parseMidi(new Uint8Array(bytes)));
  assert.equal(dst.project.bpm, 120);
  assert.ok(!dst.project.automations.some((a) => a.target?.kind === 'tempo'));
});

test('a file cut off mid-event parses without NaN notes', () => {
  const bytes = [
    ...'MThd'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    ...'MTrk'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 8, // the chunk claims 8 bytes but ends mid event
    0x00, 0x90, 60, 100, // note-on
    0x18, 0x80, 60, // note-off without its velocity byte
  ];
  const midi = parseMidi(new Uint8Array(bytes));
  const [n] = midi.tracks[0].notes;
  assert.deepEqual([n.tick, n.dur, n.key, n.vel], [0, 24, 60, 100]);
  const dst = new Store();
  const pat = importMidi(dst, midi);
  const ch = dst.project.channels.at(-1);
  assert.deepEqual(pat.notes[ch.id].map((x) => [x.p, x.s, x.l]), [[60, 0, 1]]);
});

test('a missing division falls back to 96 ticks per quarter', () => {
  const bytes = [
    ...'MThd'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 6, 0, 0, 0, 1, 0, 0, // division 0
    ...'MTrk'.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 12,
    0x60, 0x90, 60, 100, // note-on at tick 96
    0x18, 0x80, 60, 0,
    0x00, 0xff, 0x2f, 0x00,
  ];
  const midi = parseMidi(new Uint8Array(bytes));
  const dst = new Store();
  const pat = importMidi(dst, midi);
  const ch = dst.project.channels.at(-1);
  assert.deepEqual(pat.notes[ch.id].map((x) => [x.p, x.s, x.l]), [[60, 4, 1]]);
});

test('tempo changes stay aligned with MIDI placed later in the playlist', () => {
  const s = new Store();
  const tr = { name: 'Keys', programs: new Map(), notes: [{ tick: 0, ch: 0, key: 60, dur: 960, vel: 96 }] };
  importMidi(s, { division: 96, tempo: 500000, tempos: [{ tick: 6, us: 750000 }], tracks: [tr] }, { track: 2, start: 16 });
  const [tempo] = s.project.playlist.clips;
  assert.deepEqual([tempo.track, tempo.start], [3, 16]);
  assert.deepEqual(s.automation(tempo.autoId).points.map((p) => p.x), [0, 0.25]);
  s.project.mode = 'song';
  const map = new TempoMap(s);
  assert.equal(Math.round(map.bpm(16)), 120);
  assert.equal(Math.round(map.bpm(17)), 80);
});
