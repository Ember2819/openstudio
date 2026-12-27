import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { parseFlp, importFlp, mapChannel, mapEffect, flpSamplePaths } from '../src/flp.js';

import { buildFlp, ev, item, utf16, mixerRecord, withEvents, varint } from './flp-fixture.mjs';

test('parseFlp reads the project, channels, patterns, playlist and mixer', () => {
  const f = parseFlp(buildFlp());
  assert.equal(f.version, '21.0.3.3517');
  assert.equal(f.bpm, 128.5);
  assert.equal(f.title, 'Night Drive');
  assert.equal(f.ppq, 96);
  assert.deepEqual(f.channels.map((c) => [c.name, c.kind, c.plugin]), [['Lead', 'generator', '3x Osc'], ['Kick', 'sampler', ''], ['Layer', 'layer', ''], ['Serum Pad', 'generator', 'Fruity Wrapper'], ['Clap', 'audio', '']]);
  assert.equal(f.channels[0].color, '#a02030');
  assert.equal(f.channels[0].insert, 2);
  assert.deepEqual(f.channels[2].layer, [0, 3]);
  assert.equal(f.patterns[0].name, 'Verse');
  assert.equal(f.patterns[0].color, '#ff0000');
  assert.equal(f.patterns[0].notes.length, 4);
  assert.equal(f.arrangements[0].items.length, 4);
  assert.equal(f.arrangements[0].items[3].channel, 4);
  assert.equal(f.arrangements[0].items[1].muted, true);
  assert.equal(f.arrangements[0].items[1].startOffset, 96);
  assert.equal(f.arrangements[0].tracks[0].name, 'Drums');
  assert.equal(f.inserts.length, 4);
  assert.equal(f.inserts[1].vol, 8000);
  assert.deepEqual(f.inserts[1].fx.map((x) => x.plugin), ['Fruity Reeverb 2', 'Fruity NoteBook 2', 'Gross Beat']);
  assert.deepEqual(f.inserts[3].routes, [2]);
  assert.deepEqual(flpSamplePaths(f), ['C:\\Samples\\Kicks\\Big Kick.wav', 'D:\\Loops\\Clap.wav']);
});

test('importFlp builds a playable OpenStudio project', () => {
  const store = new Store();
  const flp = parseFlp(buildFlp());
  const report = importFlp(store, flp, { name: 'file' });
  store.finishLoad();
  const p = store.project;
  assert.equal(p.name, 'Night Drive');
  assert.equal(p.bpm, 128.5);
  assert.equal(p.mode, 'song');
  assert.deepEqual(p.channels.map((c) => c.name), ['Lead', 'Kick', 'Serum Pad', 'Clap']);
  const [lead, kick, pad] = p.channels;
  assert.equal(lead.type, 'synth');
  assert.equal(lead.mixer, 2);
  assert.equal(lead.vol, 0.5);
  assert.equal(lead.pan, -0.5);
  assert.equal(kick.type, 'drum', 'missing sample falls back to a drum voice');
  assert.equal(kick.voice, 'kick');
  assert.equal(pad.type, 'wavetable', 'a Serum VST becomes the wavetable synth');
  assert.equal(pad.params.posLfo, 0.35, 'with the Morph Pad preset');
  assert.deepEqual(report.missingSamples, ['C:\\Samples\\Kicks\\Big Kick.wav', 'D:\\Loops\\Clap.wav']);
  assert.ok(report.substituted.some((s) => s.includes('Serum Pad')));
  assert.deepEqual(report.skipped, ['Gross Beat (insert 1)']);

  const verse = p.patterns[0];
  assert.equal(verse.name, 'Verse');
  assert.deepEqual(verse.notes[kick.id].map((n) => [n.s, n.l, n.v]), [[0, 1, 100 / 128], [4, 1, 1]]);
  const leadNotes = verse.notes[lead.id];
  assert.deepEqual(leadNotes.map((n) => [n.p, n.s, n.l]), [[72, 0, 8], [67, 8, 4]], 'the layer note reaches the lead');
  assert.equal(leadNotes[0].pan, -1);
  assert.equal(leadNotes[0].fine, 50);
  assert.equal(leadNotes[0].mx, undefined, 'centred mod X is left out');
  assert.deepEqual([leadNotes[1].mx, leadNotes[1].my, leadNotes[1].sl], [-0.5, 0.5, true], 'mod X / Y and the slide flag');
  assert.deepEqual(verse.notes[pad.id].map((n) => n.p), [67], 'and the other layer child');
  assert.equal(p.patterns[1].name, 'Empty but named');

  assert.equal(p.playlist.clips.length, 3, 'the clip of a missing pattern is dropped');
  const [c1, c2, c3] = p.playlist.clips;
  const standIn = store.pattern(c3.pat);
  assert.equal(standIn.name, 'Clap (audio clip)');
  assert.deepEqual([c3.track, c3.start, c3.len], [4, 4, 1]);
  assert.equal(p.channels[3].type, 'drum');
  assert.equal(standIn.notes[p.channels[3].id].length, 1);
  assert.deepEqual([c1.track, c1.start, c1.len, c1.offset, c1.mute], [0, 0, 16, 0, false]);
  assert.deepEqual([c2.start, c2.offset, c2.mute], [16, 4, true]);
  assert.equal(p.playlist.tracks[0].name, 'Drums');
  assert.equal(p.playlist.tracks[0].color, '#00ff00');
  assert.equal(p.playlist.tracks[1].mute, true);

  assert.equal(p.mixer[1].name, 'Drum bus');
  assert.equal(p.mixer[1].vol, 0.5);
  assert.deepEqual(p.mixer[1].fx.filter(Boolean).map((x) => x.type), ['reverb']);
  assert.equal(p.mixer[2].pan, 0.5);
  assert.equal(p.mixer[3].sends[2], 0.8);
  assert.equal(p.mixer[3].master, false);
  assert.equal(p.mixer[3].mute, true, 'flag 0x08 off = insert disabled');
  assert.notEqual(p.mixer[2].master, false);
});

test('importFlp loads samples it is given', () => {
  const store = new Store();
  const data = new ArrayBuffer(16);
  importFlp(store, parseFlp(buildFlp()), { samples: new Map([['C:\\Samples\\Kicks\\Big Kick.wav', { name: 'Big Kick.wav', data }]]) });
  const kick = store.project.channels.find((c) => c.name === 'Kick');
  assert.equal(kick.type, 'sampler');
  assert.equal(store.samples.get(kick.sampleId).data, data);
});

test('inserts without routing data stay on the master (older FL versions)', () => {
  const flp = parseFlp(buildFlp());
  for (const ins of flp.inserts) ins.routes = null;
  const store = new Store();
  importFlp(store, flp);
  assert.ok(store.project.mixer.slice(1, 4).every((m) => m.master !== false));
});

test('parseFlp rejects other files', () => {
  assert.throws(() => parseFlp(new Uint8Array([1, 2, 3])), /Not an FL Studio project/);
  assert.throws(() => parseFlp(Buffer.from('MThd\0\0\0\x06\0\0\0\x01\0\x60xxxxxxxxxx')), /Not an FL Studio project/);
});

test('channel and effect mapping', () => {
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'Sytrus', name: 'Bells' }), { type: 'fm' });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'Fruity Wrapper', name: 'Serum Reese' }), { type: 'wavetable', preset: 'Growl Bass' });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'Harmor', name: 'Harmor' }), { type: 'wavetable', preset: 'Digital Lead' });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'Fruity Wrapper', name: 'Nexus Piano' }), { type: 'sf', program: 0 });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'FLEX', name: 'Open Hat' }), { type: 'drum', voice: 'openhat' });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'Harmor', name: '808 Bass' }), { type: 'wavetable', preset: 'Growl Bass' });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'FLEX', name: '808 Bass' }), { type: 'sf', program: 38 });
  assert.deepEqual(mapChannel({ kind: 'generator', plugin: 'FPC', name: 'FPC' }), { type: 'sf', bank: 128, program: 0, kit: true });
  assert.deepEqual(mapChannel({ kind: 'sampler', plugin: '', name: 'Snare 3', sample: '' }), { type: 'drum', voice: 'snare' });
  assert.equal(mapEffect('Fruity parametric EQ 2'), 'eq');
  assert.equal(mapEffect('Fruity Limiter'), 'limiter');
  assert.equal(mapEffect('Fruity Wrapper', 'Valhalla VintageVerb'), 'reverb');
  assert.equal(mapEffect('Fruity NoteBook 2'), null);
});

test('a failed conversion leaves the active project and sample bank intact', () => {
  const store = new Store();
  store.addPattern('Active work');
  store.addSample('recording.wav', new ArrayBuffer(16));
  const before = store.serialize();
  const flp = parseFlp(buildFlp());
  flp.inserts.push(null);
  assert.throws(() => importFlp(store, flp));
  assert.equal(store.serialize(), before);
});

test('several FL Studio paths pointing at the same sample share one audio entry after import', () => {
  const store = new Store();
  const flp = parseFlp(buildFlp());
  const data = new ArrayBuffer(256);
  const samples = new Map(flpSamplePaths(flp).map((path) => [path, { name: 'Hit.wav', data }]));
  importFlp(store, flp, { samples });
  const samplerIds = store.project.channels.filter((c) => c.type === 'sampler').map((c) => c.sampleId);
  samplerIds.push(...store.project.playlist.clips.filter((c) => c.type === 'audio').map((c) => c.sampleId));
  assert.equal(samplerIds.length, 2);
  assert.equal(samplerIds[0], samplerIds[1]);
  assert.equal(store.samples.size, 1);
});

test('FLP arrangement lanes beyond 125 stay separate through import and save', () => {
  const store = new Store();
  for (const index of [124, 125, 199, 255, 499]) {
    const flp = parseFlp(buildFlp(index));
    importFlp(store, flp);
    store.load(store.serialize());
    assert.equal(store.project.playlist.clips[1].track, index);
  }
});

test('choosing an arrangement retains cue positions, clip groups and its initial meter through save', () => {
  const data = withEvents(buildFlp(),
    ev(65, 1), ev(148, 0), ev(205, utf16('Pattern marker')),
    ev(99, 1), ev(241, utf16('Short edit')),
    ev(148, 0x08000000), ev(33, 3), ev(34, 4), ev(205, utf16('Start')),
    ev(148, 120), ev(205, utf16('Break')),
    ev(148, 0x08000000 + 288), ev(33, 6), ev(34, 8),
    ev(233, [0, 1, 2].flatMap((track) => item({ track, pos: track * 72, len: 96, pattern: 1, group: track < 2 ? 97 : 95 }))));
  const f = parseFlp(data);
  const s = new Store();
  assert.equal(importFlp(s, f).arrangement, 0);
  assert.deepEqual(s.project.markers, []);
  const report = importFlp(s, f, { arrangement: 1 });
  assert.equal(report.arrangementName, 'Short edit');
  assert.equal(report.meterChanges, 1);
  assert.equal(report.markers, 3);
  assert.deepEqual(s.project.timeSig, [3, 4]);
  const fresh = new Store();
  fresh.load(s.serialize());
  assert.deepEqual(fresh.project.markers.map((m) => [m.step, m.name]), [[0, 'Start · 3/4'], [5, 'Break'], [12, '6/8']]);
  const [a, b, c] = fresh.project.playlist.clips;
  assert.ok(a.group && a.group === b.group);
  assert.equal(c.group, undefined, 'a singleton group is dropped');
  const before = s.snapshot();
  assert.throws(() => importFlp(s, f, { arrangement: 2 }), /arrangement/);
  assert.equal(s.snapshot(), before);
});

test('mixer stand-ins keep their original slot and enabled state', () => {
  const f = parseFlp(withEvents(buildFlp(), ev(225, [...mixerRecord(1, 0, 0, 0), ...mixerRecord(1, 0, 1, 2)])));
  const fx = f.inserts[1].fx;
  fx[2].plugin = 'Fruity Reeverb 2';
  const store = new Store();
  importFlp(store, f);
  const rack = store.project.mixer[1].fx;
  assert.equal(rack[0].on, false);
  assert.equal(rack[1], null);
  assert.equal(rack[2].on, true);
});

test('corrupt FLP chunks and incomplete events do not become partial projects', () => {
  const source = buildFlp();
  assert.throws(() => parseFlp(source.subarray(0, -1)), /truncated/);
  for (const fragment of [[64], [1], [130, 0, 0], [193, 0x80], [193, 3, 55], [196, 128, 128, 128, 128, 128, 0]]) {
    assert.throws(() => parseFlp(withEvents(source, fragment)), /Incomplete|Invalid/);
  }
});

test('a large pattern parses without spilling a note block onto the call stack', () => {
  const count = 200000;
  const block = Buffer.alloc(24 * count);
  const f = parseFlp(withEvents(buildFlp(), ev(65, 9), [224, ...varint(block.length)], block));
  assert.equal(f.patterns.at(-1).notes.length, count);
});

test('nested and cyclic layers only trigger each child once and stay in the supported note range', () => {
  const f = parseFlp(buildFlp());
  f.channels[2].layer.push(2, 0);
  const n = f.patterns[0].notes.at(-1);
  Object.assign(n, { key: 130, pan: 180, fine: 255 });
  const store = new Store();
  importFlp(store, f);
  const notes = store.currentPattern.notes[store.project.channels[0].id];
  assert.deepEqual(notes.map((n) => n.p), [72, 127]);
  assert.equal(notes[1].pan, 1);
  assert.equal(notes[1].fine, 120);
  const before = store.snapshot();
  f.ppq = 1;
  n.pos = 0xffffffff;
  assert.throws(() => importFlp(store, f), /timeline/);
  assert.equal(store.snapshot(), before);
});

test('disabled audio channels keep their clips muted after removal from the rack', () => {
  const flp = parseFlp(buildFlp());
  const channel = flp.channels.find((c) => c.kind === 'audio');
  channel.enabled = false;
  const store = new Store();
  importFlp(store, flp, { samples: new Map([[channel.sample, { name: 'Clap.wav', data: new ArrayBuffer(8) }]]) });
  assert.equal(store.project.playlist.clips.find((c) => c.type === 'audio').mute, true);
});
