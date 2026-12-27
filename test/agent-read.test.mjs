import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('a compact project index keeps ids, meter, revision and counts without parameter dumps', async () => {
  const app = makeApp();
  await call(app, 'setup_song', { style: 'house' });
  await call(app, 'build_song', { structure: 'short' });
  const full = await call(app, 'get_project');
  const index = await call(app, 'get_project', { detail: 'index' });
  const summary = await call(app, 'get_project', { detail: 'summary' });
  assert.equal(index.revision, full.revision);
  assert.equal(summary.revision, full.revision);
  assert.deepEqual(index.channels.map((c) => c.id), full.channels.map((c) => c.id));
  assert.equal(index.channels[0].params, undefined);
  assert.equal(summary.channels, undefined);
  assert.equal(summary.counts.patterns, full.patterns.length);
  assert.equal(summary.counts.markers, 4);
  assert.equal(summary.playlist.clipCount, full.playlist.clipCount);
  assert.equal(summary.history.undoSteps, 2);
  assert.ok(JSON.stringify(summary).length < JSON.stringify(full).length / 4);
});

test('notes page across channels in rack order with stable ties, time filters and stale edit detection', async () => {
  const app = makeApp();
  const p = app.store.project;
  const note = (start, pitch) => ({ start, pitch, length: 1, velocity: 0.624827 });
  await call(app, 'set_notes', { parts: [
    { channel: 'Kick', notes: [note(3, 60), note(2, 63), note(2, 62), note(4, 69)] },
    { channel: 'Clap', notes: [note(2, 60), note(3, 61), note(0, 59)] },
  ] });
  const opts = { from: 2, to: 4, limit: 2 };
  const a = await call(app, 'get_pattern', opts);
  assert.deepEqual(a.page, { offset: 0, returned: 2, total: 5, nextOffset: 2 });
  assert.deepEqual(a.channels[0].notes.map((n) => n.pitch), [62, 63]);
  assert.equal(a.channels.length, 1);
  const b = await call(app, 'get_pattern', { ...opts, offset: a.page.nextOffset, expectedRevision: a.revision });
  assert.deepEqual(b.channels.map((c) => [c.name, c.notes[0].pitch]), [['Kick', 60], ['Clap', 60]]);
  const c = await call(app, 'get_pattern', { ...opts, offset: b.page.nextOffset });
  assert.deepEqual(c.page, { offset: 4, returned: 1, total: 5, nextOffset: null });
  assert.equal(c.channels[0].notes[0].pitch, 61);
  p.bpm++;
  assert.match(await callFails(app, 'get_pattern', { ...opts, offset: 2, expectedRevision: a.revision }), /revision/i);
  assert.match(await callFails(app, 'get_pattern', { from: 4, to: 3 }), /from/);
  const whole = await call(app, 'get_pattern');
  assert.equal(whole.channels[0].notes.length, 4);
  assert.equal(whole.channels[1].notes.length, 3);
  await call(app, 'set_notes', { channel: 'Kick', notes: whole.channels[0].notes });
  assert.equal(app.store.currentPattern.notes[p.channels[0].id][0].v, 0.624827);
});

test('playlist pages include overlapping clips but exclude clips exactly outside the range', async () => {
  const app = makeApp();
  const pattern = app.store.currentPattern.id;
  const clip = (track, start) => ({ type: 'pattern', pattern, track, start, length: 4 });
  await call(app, 'add_clips', { clips: [clip(1, 5), clip(3, 0), clip(0, 7), clip(2, 8), clip(0, 3)] });
  const a = await call(app, 'get_playlist', { from: 4, to: 8, limit: 2 });
  assert.deepEqual(a.page, { offset: 0, returned: 2, total: 3, nextOffset: 2 });
  assert.deepEqual(a.clips.map((c) => c.start), [3, 7]);
  const b = await call(app, 'get_playlist', { from: 4, to: 8, offset: 2, expectedRevision: a.revision });
  assert.deepEqual(b.clips.map((c) => c.start), [5]);
  assert.equal(b.page.nextOffset, null);
  assert.equal(b.tracks.length, 4);
  assert.equal(b.endStep, 12);
  await call(app, 'update_clips', { clips: [{ id: b.clips[0].id, start: 0 }] });
  assert.match(await callFails(app, 'get_playlist', { expectedRevision: a.revision }), /revision/i);
  assert.match(await callFails(app, 'get_playlist', { from: 8, to: 8 }), /from/);
});

test('audio-only edits to another clip type, duplicate ids and mismatched sources fail atomically', async () => {
  const app = makeApp();
  const clip = { type: 'pattern', pattern: app.store.currentPattern.id, track: 0, start: 0 };
  const { added: [a] } = await call(app, 'add_clips', { clips: [clip] });
  const before = app.store.snapshot();
  for (const field of ['gain', 'fadeIn', 'fadeOut', 'pitch', 'reverse', 'stretch']) {
    const value = field === 'stretch' ? null : field === 'reverse' ? true : 1;
    assert.match(await callFails(app, 'update_clips', { clips: [{ id: a.id, [field]: value }] }), /audio/i);
  }
  assert.match(await callFails(app, 'add_clips', { clips: [{ ...clip, sample: 1 }] }), /sample/);
  assert.match(await callFails(app, 'update_clips', { clips: [{ id: a.id, start: 3 }, { id: a.id, start: 4 }] }), /duplicate|once/i);
  assert.equal(app.store.snapshot(), before);
});

test('resizing a pattern or replacing a sample during decoding never commits a stale multi-clip plan', async () => {
  const app = makeApp();
  const pattern = app.store.currentPattern.id;
  const sample = app.store.addSample('a.wav', new ArrayBuffer(4));
  const clips = [{ type: 'pattern', pattern, track: 0, start: 0 }, { type: 'audio', sample, track: 0, start: 32 }];
  app.engine.ensureSample = async () => {
    app.store.project.patterns[0].bars = 4;
    return { duration: 1 };
  };
  assert.match(await callFails(app, 'add_clips', { clips }), /changed/);
  assert.equal(app.store.project.playlist.clips.length, 0);
  app.engine.ensureSample = async () => {
    app.store.samples.set(sample, { name: 'b.wav', data: new ArrayBuffer(4) });
    return { duration: 1 };
  };
  assert.match(await callFails(app, 'add_clips', { clips }), /changed/);
  assert.equal(app.store.project.playlist.clips.length, 0);
});

test('a velocity ramp field cannot turn a velocity change into a non-finite value', async () => {
  const app = makeApp();
  await call(app, 'set_steps', { channel: 'Kick', grid: 'x...' });
  const before = app.store.snapshot();
  const args = { channel: 'Kick', op: 'velocity', velocity: { from: 0.5 } };
  assert.match(await callFails(app, 'transform_notes', args), /set.*scale.*add/);
  assert.equal(app.store.snapshot(), before);
});

test('humanize produces the same notes in preview and commit and supports another seed', async () => {
  const app = makeApp();
  await call(app, 'set_steps', { channel: 'Kick', grid: 'x..x..x.' });
  const args = { channel: 'Kick', op: 'humanize' };
  const edits = [{ tool: 'transform_notes', arguments: args }];
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  const committed = await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.deepEqual(committed.results, preview.results);
  app.store.undo();
  const another = await call(app, 'transform_notes', { ...args, seed: 2 });
  assert.notDeepEqual(another.notes, preview.results[0].value.notes);
});

test('all MIDI pitches are readable, filterable and writable including the last eight keys', async () => {
  const app = makeApp();
  const pitch = Array.from({ length: 128 }, (_, p) => p);
  await call(app, 'set_notes', { channel: 'Hat', notes: pitch.map((p) => ({ pitch: p, start: p, length: 0.01 })) });
  const [read] = (await call(app, 'get_pattern', { channel: 'Hat' })).channels;
  assert.equal(read.notes[127].name, 'G10');
  await call(app, 'set_notes', { channel: 'Hat', notes: read.notes });
  const mute = await call(app, 'transform_notes', { channel: 'Hat', op: 'mute', filter: { pitchMin: 'C10' } });
  assert.equal(mute.changed, 8);
  assert.match(await callFails(app, 'transform_notes', { channel: 'Hat', op: 'transpose', semitones: 1 }), /127/);
  assert.deepEqual((await call(app, 'get_pattern', { channel: 'Hat' })).channels[0].notes.map((n) => n.pitch), pitch);
});
