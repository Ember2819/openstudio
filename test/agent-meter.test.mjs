import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';

test('generated clips, section markers, note bounds and durations share the project meter', async () => {
  for (const [num, den] of [[3, 4], [6, 8], [5, 4], [7, 8], [1, 16], [4, 4]]) {
    const app = makeApp();
    const s = app.store;
    await call(app, 'set_project', { timeSig: [num, den] });
    await call(app, 'setup_song', { style: 'house', bpm: 120 });
    const song = await call(app, 'build_song', { structure: [
      { name: 'Lift', bars: 3, kind: 'intro' },
      { name: 'Peak', bars: 4, kind: 'drop' },
    ] });
    const bar = 16 * num / den;
    assert.equal(s.playlistEndStep(), 7 * bar);
    assert.equal(song.seconds, Math.round(7 * bar / 8));
    assert.deepEqual(s.project.markers.map((m) => [m.name, m.step]), [['Lift', 0], ['Peak', 3 * bar]]);
    assert.ok(s.currentPattern);
    assert.equal(s.project.selected.pattern, s.currentPattern.id);
    for (const p of s.project.patterns) {
      assert.equal(s.patternSteps(p), p.bars * bar);
      for (const notes of Object.values(p.notes)) {
        assert.ok(notes.every((n) => n.s >= 0 && n.l > 0 && n.s + n.l <= p.bars * bar + 1e-6));
      }
    }
    assert.ok(song.patterns.every((pat) => s.pattern(pat.id)));
    const ch = s.project.channels.find((c) => c.role === 'kick');
    const pattern = await call(app, 'add_pattern');
    await call(app, 'compose', { bars: 4, pattern: pattern.id, parts: [{ channel: ch.id }] });
    assert.equal(s.patternSteps(s.pattern(pattern.id)), 4 * bar);
    assert.ok(s.pattern(pattern.id).notes[ch.id].some((n) => n.s >= 3 * bar));
  }
});

test('setup_song clear removes stale project bindings, loop, automation and mix in one reversible edit', async () => {
  const app = makeApp();
  const s = app.store;
  const old = s.selectedChannel.id;
  await call(app, 'setup_song', { style: 'house', key: 'D minor' });
  await call(app, 'build_song', { structure: 'short' });
  await call(app, 'create_automation', { target: { kind: 'tempo' } });
  s.project.controllerLinks.push({ target: { kind: 'channel', id: old, param: 'vol' }, channel: -1, cc: 2 });
  s.project.mixer[0].mute = true;
  s.project.loop = { start: 32, end: 48 };
  s.project.playlist.tracks[0].mute = true;
  const before = s.snapshot();
  await call(app, 'setup_song', { style: 'rock', mix: false, clear: true });
  assert.equal(s.project.automations.length + s.project.markers.length + s.project.controllerLinks.length, 0);
  assert.equal(s.project.loop, null);
  assert.equal(s.project.mixer[0].mute, false);
  assert.ok(s.project.mixer.every((m) => !m.bus && !m.fx.some(Boolean)));
  assert.equal(s.project.playlist.tracks[0].mute, false);
  assert.equal(s.project.song.structure, undefined);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('an explicit long step grid preserves trailing rests in the current meter', async () => {
  const app = makeApp();
  await call(app, 'set_project', { timeSig: [6, 8] });
  const made = await call(app, 'add_pattern');
  const grid = 'x........... | ............ | ............';
  const part = await call(app, 'set_steps', { channel: 'Kick', pattern: made.id, grid });
  assert.equal(part.steps, 36);
  assert.equal(part.bars, 3);
});

test('an oversized implicit composition and repeated channel directives fail before overwriting data', async () => {
  const app = makeApp();
  const s = app.store;
  s.currentPattern.bars = 80;
  s.toggleStep(s.currentPattern, s.selectedChannel.id, 0, true);
  const part = { channel: s.selectedChannel.id };
  const before = s.snapshot();
  assert.match(await callFails(app, 'compose', { parts: [part], key: 'F minor' }), /64/);
  assert.match(await callFails(app, 'compose', { bars: 2, parts: [part, part], key: 'F minor' }), /once|duplicate/i);
  assert.equal(s.snapshot(), before);
});

test('a rebuild keeps manual markers, reports repeated section names separately and can skip labels', async () => {
  const app = makeApp();
  const p = app.store.project;
  const structure = [
    { name: 'Take', kind: 'intro', bars: 1, energy: 0.3 },
    { name: 'Take', kind: 'drop', bars: 1, energy: 1 },
  ];
  await call(app, 'setup_song', { style: 'house' });
  const first = await call(app, 'build_song', { structure });
  assert.notDeepEqual(first.sections[0].plays, first.sections[1].plays);
  const id = p.markers[0].id;
  await call(app, 'markers', { action: 'rename', id, name: 'Keep' });
  await call(app, 'markers', { action: 'add', step: 0, name: 'Overdub' });
  await call(app, 'markers', { action: 'loop', id });
  assert.deepEqual(p.loop, { start: 0, end: 16 });
  await call(app, 'build_song', { structure, clear: true, markers: false });
  assert.deepEqual(p.markers.map((m) => m.name), ['Keep', 'Overdub']);
  assert.equal(p.loop, null);
  await call(app, 'build_song', { structure, clear: true });
  assert.deepEqual(p.markers.map((m) => m.step), [0, 0, 16]);
});

test('an empty edited rack still needs confirmation, and recording protects the arrangement', async () => {
  const app = makeApp();
  app.store.selectedChannel.name = 'My drum';
  const before = app.store.snapshot();
  assert.match(await callFails(app, 'setup_song', { style: 'house' }), /clear: true/);
  app.recorder = { capturing: true };
  assert.match(await callFails(app, 'setup_song', { style: 'house', clear: true }), /recording/);
  assert.match(await callFails(app, 'build_song', { style: 'house', key: 'G major', clear: true }), /recording/);
  assert.equal(app.store.snapshot(), before);
});

test('a complete arrangement can be previewed and applied atomically', async () => {
  const app = makeApp();
  const edits = [
    { tool: 'set_project', arguments: { timeSig: [7, 8] } },
    { tool: 'setup_song', arguments: { style: 'house', clear: true } },
    { tool: 'build_song', arguments: { structure: 'short' } },
  ];
  const before = app.store.snapshot();
  app.transport.seek(40);
  app.transport.setLoop(true);
  const preview = await call(app, 'apply_edits', { edits, dryRun: true });
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.transport.position(), 40);
  assert.equal(app.transport.loopEnabled, true);
  const applied = await call(app, 'apply_edits', { edits, expectedRevision: preview.revision });
  assert.deepEqual(applied.results, preview.results);
  assert.equal(app.store.playlistEndStep(), 24 * 14);
  assert.equal(app.transport.position(), 0);
  assert.equal(app.transport.loopEnabled, false);
  app.store.undo();
  assert.equal(app.store.snapshot(), before);
});
