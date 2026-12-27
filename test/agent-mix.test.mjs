import test from 'node:test';
import assert from 'node:assert/strict';
import { MIX_ROLES } from '../src/agent/music/styles.js';
import { link } from '../src/controllers.js';
import { busiestWindow, stemCopy, stemSources } from '../src/agent/stems.js';
import { autoMix, prepareMix } from '../src/agent/automix.js';
import { makeApp, call } from './agent-fixture.mjs';

function project() {
  const app = makeApp();
  const s = app.store;
  s.project.timeSig = [6, 8];
  s.currentPattern.bars = 6;
  s.toggleStep(s.currentPattern, s.selectedChannel.id, 60, true);
  return app;
}

const levels = { rmsDb: -16, peakDb: 2 };

test('the mix plan and all calibration passes commit once, only after measurement, in the project meter', async () => {
  const app = project();
  const before = app.store.snapshot();
  const observed = [];
  const report = await autoMix({}, app, async (draft, opts) => {
    assert.notEqual(draft.store, app.store);
    assert.equal(app.store.snapshot(), before);
    assert.equal(app.store.undoStack.length, 0);
    observed.push([opts.from, opts.to]);
    if (!draft.store.project.mixer[0].fx.some(Boolean)) {
      assert.equal(draft.store.snapshot(), before);
      assert.ok(!opts.only);
      return { rmsDb: -25, peakDb: -13 };
    }
    return opts.only ? { rmsDb: -38, peakDb: -21 } : levels;
  });
  assert.equal(report.calibrated, true);
  assert.equal(report.measuredBars, '3-6');
  assert.deepEqual(report.master.before, { rmsDb: -25, peakDb: -13 });
  assert.equal(report.stems[0].targetDb, levels.rmsDb + MIX_ROLES.kick.rel);
  assert.equal(report.changes.find((row) => row.track === 0).effects[1].type, 'limiter');
  assert.ok(observed.every(([start, end]) => start === 24 && end === 72));
  assert.equal(app.store.undoStack.length, 1);
  assert.ok(app.store.project.mixer[0].vol < 0.8);
  const after = app.store.snapshot();
  app.store.undo();
  assert.equal(app.store.snapshot(), before);
  app.store.redo();
  assert.equal(app.store.snapshot(), after);
});

test('mixing fails cleanly on render error, cancellation or a concurrent edit', async () => {
  for (const why of ['render', 'cancel', 'edit', 'switch']) {
    const app = project();
    const controller = new AbortController();
    app.signal = controller.signal;
    let expected = app.store.snapshot();
    let n = 0;
    const job = autoMix({}, app, async () => {
      if (++n === 2) {
        if (why === 'render') throw new Error('Measurement failed');
        if (why === 'cancel') controller.abort();
        if (why === 'edit') app.store.project.mixer[0].pan = 0.42;
        if (why === 'switch') app.store.resetToDefault();
        expected = app.store.snapshot();
      }
      return levels;
    });
    await assert.rejects(job, /failed|abort|changed/i);
    assert.equal(n, 2);
    assert.equal(app.store.snapshot(), expected);
    assert.equal(app.store.undoStack.length, 0);
    assert.equal(app.store.dirty, false);
  }
});

test('changing the selected channel during calibration keeps the new selection', async () => {
  const app = project();
  const other = app.store.project.channels.at(-1).id;
  await autoMix({}, app, async () => {
    app.store.selectChannel(other);
    return levels;
  });
  assert.equal(app.store.selectedChannel.id, other);
  assert.equal(app.store.undoStack.length, 1);
});

test('an existing send out of a shared effect bus cannot create a cycle when remixing', async () => {
  const app = makeApp();
  await call(app, 'setup_song', { style: 'pop' });
  const { store } = app;
  const bus = store.project.mixer.findIndex((m) => m.bus === 'reverb');
  const target = store.project.mixer.findIndex((m) => m.sends[bus] > 0);
  assert.ok(bus > 0 && target > 0);
  delete store.project.mixer[target].sends[bus];
  store.project.mixer[bus].sends[target] = 0.3;
  await call(app, 'auto_mix', { calibrate: false });
  assert.equal(store.project.mixer[bus].sends[target], 0.3);
  assert.equal(store.project.mixer[target].sends[bus], undefined);
});

test('musical analysis reports the requested scope, meter and tempo changes without touching playback', async () => {
  const app = project();
  const s = app.store;
  s.project.bpm = 120;
  s.addClip({ track: 0, start: 0, len: 24, pat: s.currentPattern.id });
  await call(app, 'create_automation', { target: { kind: 'tempo' }, track: 1, start: 12, length: 12, points: [{ step: 0, value: 60 }] });
  const song = await call(app, 'analyze_song', { scope: 'song' });
  assert.equal(song.mode, 'song');
  assert.equal(song.bars, 2);
  assert.equal(song.seconds, 5); // 12 steps at 120 BPM and 12 at 60 BPM
  assert.equal(s.project.mode, 'pattern');
  s.project.mode = 'song';
  const pattern = await call(app, 'analyze_song', { scope: 'pattern' });
  assert.equal(pattern.mode, 'pattern');
  assert.equal(pattern.bars, 6);
  assert.equal(pattern.seconds, 9);
  assert.equal(s.project.mode, 'song');
  assert.ok(!pattern.warnings.some((w) => w.area === 'structure'));
});

test('sparse arrangements produce bounded reports that respect muted and soloed parts', async () => {
  const app = project();
  const s = app.store;
  s.project.mode = 'song';
  const [a, b, c] = s.project.channels;
  for (const ch of [a, b, c]) s.toggleStep(s.currentPattern, ch.id, 1, true);
  a.solo = b.solo = b.mute = true;
  s.addClip({ track: 0, start: 120000000, offset: 720000000, len: 12, pat: s.currentPattern.id });
  const report = await call(app, 'analyze_song');
  assert.equal(report.bars, 10000001);
  assert.ok(report.energy.sections.length <= 64);
  assert.equal(report.channels[0].notes, 1);
  assert.equal(report.channels[1].muted, true);
  assert.equal(report.channels[2].muted, true);
});

test('the last channel on a shared, grouped, pad or audio insert cannot recolor the entire submix', async () => {
  for (const reason of ['channel', 'routed pad', 'lane', 'receive', 'group']) {
    const app = makeApp();
    const p = app.store.project;
    const m = p.mixer[1];
    Object.assign(m, { pan: -0.6, vol: 0.34, sends: { 10: 0.2 } });
    if (reason === 'channel') p.channels[2].mixer = 1;
    if (reason === 'routed pad') app.store._addChannel({ name: 'Kit', type: 'pads', mixer: 9 }).pads[3].mixer = 1;
    if (reason === 'lane') p.playlist.tracks[22].mixer = 1;
    if (reason === 'receive') p.mixer[4].sends[1] = 0.66;
    if (reason === 'group') m.group = 2;
    const before = structuredClone(m);
    const { plan } = await call(app, 'auto_mix', { calibrate: false });
    assert.match(plan.channels[0].note, /shared|grouped/);
    assert.deepEqual(m, before, reason);
  }
});

test('remixing respects hand-adjusted sends, levels, deleted routes and edited or disabled slots after reopening', async () => {
  const app = makeApp();
  const s = app.store;
  const { buses } = (await call(app, 'auto_mix', { calibrate: false })).plan;
  const { reverb: bus, delay } = buses;
  const p = s.project;
  p.mixer[2].sends[bus] = 0.12;
  p.mixer[1].sends[delay] = 0;
  delete p.mixer[3].sends[bus];
  Object.assign(p.mixer[bus], { vol: 0.53, pan: -0.5 });
  p.mixer[bus].fx[0].params.size = 4.15;
  p.mixer[2].fx[0].params.cutoff = 712;
  p.mixer[3].fx[0].on = false;
  p.mixer[4].master = false;
  delete p.mixer[4].sends[bus];
  s.replaceEffect(0, 1, null);
  s.load(s.serialize());
  const { mixer } = s.project;
  const before = s.snapshot();
  await call(app, 'auto_mix', { style: 'ambient', calibrate: false });
  assert.equal(mixer[bus].vol, 0.53);
  assert.equal(mixer[bus].pan, -0.5);
  assert.equal(mixer[bus].fx[0].params.size, 4.15);
  assert.equal(mixer[2].fx[0].params.cutoff, 712);
  assert.equal(mixer[3].fx[0].on, false);
  assert.equal(mixer[2].sends[bus], 0.12);
  assert.equal(mixer[1].sends[delay], 0);
  assert.equal(mixer[3].sends[bus], undefined);
  assert.equal(mixer[4].sends[bus], undefined);
  assert.equal(mixer[0].fx.filter(Boolean).length, 1);
  assert.equal(s.snapshot(), before);
  await call(app, 'auto_mix', { style: 'ambient', calibrate: false });
  assert.equal(s.snapshot(), before);
  assert.equal(s.undoStack.length, 0, 'preserved all changes, so nothing to undo');
});

test('MIDI and automation own their controls through role changes and bus reuse', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  const { buses } = (await call(app, 'auto_mix', { calibrate: false })).plan;
  const filter = p.mixer[2].fx[0];
  const target = { kind: 'fx', track: 2, slot: 0, key: 'cutoff' };
  await call(app, 'create_automation', { target });
  link(s, 20, -1, { ...target, track: 3 });
  link(s, 21, -1, { kind: 'mixer', track: 2, param: 'pan' });
  link(s, 22, -1, { kind: 'mixer', track: 2, param: 'vol' });
  const saved = structuredClone([p.automations, p.playlist.clips, p.controllerLinks]);
  Object.assign(p.mixer[2], { pan: 0.75, vol: 0.41 });
  p.channels[1].role = p.channels[2].role = 'bass';
  p.channels[0].mixer = buses.reverb;
  const before = structuredClone(p.mixer[buses.reverb]);
  const { plan } = await call(app, 'auto_mix', { calibrate: false });
  assert.equal(plan.buses.reverb, null);
  assert.deepEqual(p.mixer[buses.reverb], before);
  assert.equal(p.mixer[2].fx[0], filter);
  assert.equal(p.mixer[2].pan, 0.75);
  assert.equal(p.mixer[2].vol, 0.41);
  assert.equal(p.mixer[3].fx[0].type, 'filter');
  assert.deepEqual([p.automations, p.playlist.clips, p.controllerLinks], saved);
});

test('changes to untouched plan settings remain possible, with inputs first and delay in range', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  const { buses } = (await call(app, 'auto_mix', { style: 'pop', calibrate: false })).plan;
  const amount = p.mixer[2].sends[buses.reverb];
  p.bpm = 10;
  p.channels[2].role = 'kick';
  await call(app, 'auto_mix', { style: 'ambient', calibrate: false });
  assert.ok(p.mixer[2].sends[buses.reverb] > amount);
  assert.equal(p.mixer[buses.delay].fx[0].params.time, 1125);
  assert.equal(p.mixer[buses.delay].fx[0].params.sync, '1/32 dotted');
  assert.equal(p.mixer[buses.reverb].fx[0].params.size, 5.5);
  assert.equal(p.mixer[3].sends[buses.reverb], undefined);
  assert.deepEqual(p.mixer[3].fx.filter(Boolean).map((f) => f.type), ['compressor']);
  s.resetMixer();
  assert.ok(p.mixer.every((m) => !m.autoMix));
  p.channels[0].mixer = 0;
  p.mixer.slice(2).forEach((m) => { m.color = '#efe54a'; });
  const { plan } = await call(app, 'auto_mix', { calibrate: false });
  assert.equal(p.channels[0].mixer, 1);
  assert.deepEqual(plan.buses, { reverb: null, delay: null });
});

test('preview and apply share one revision check and reject a stale proposal before measuring again', async () => {
  const app = project();
  const s = app.store;
  const before = s.snapshot();
  const preview = await call(app, 'auto_mix', { dryRun: true, calibrate: false });
  assert.equal(preview.changed, true);
  assert.equal(s.snapshot(), before);
  assert.equal(s.dirty, false);
  const settings = { expectedRevision: preview.revision, calibrate: false };
  const pending = await prepareMix(settings, app);
  assert.equal(s.undoStack.length, 0);
  const applied = await call(app, 'auto_mix', settings);
  assert.deepEqual(applied.plan, preview.plan);
  assert.notEqual(applied.revision, preview.revision);
  assert.throws(pending.commit, /changed/);
  await assert.rejects(autoMix(settings, app, () => assert.fail('stale')), /revision/);
  assert.equal(s.undoStack.length, 1);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('a split pad kit and shared or automated mixer faders use channel trim unless it too is linked', async () => {
  for (const reason of ['linked', 'split', 'group', 'shared', 'both']) {
    const app = project();
    const s = app.store, p = s.project;
    const ch = p.channels[0], v = ch.vol;
    if (reason === 'linked' || reason === 'both') link(s, 1, -1, { kind: 'mixer', track: 1, param: 'vol' });
    if (reason === 'both') link(s, 2, -1, { kind: 'channel', id: ch.id, param: 'vol' });
    if (reason === 'split') ch.pads = [{ mixer: 5, layers: [] }];
    if (reason === 'group') p.mixer[1].group = 1;
    if (reason === 'shared') p.playlist.tracks[0].mixer = 1;
    const only = async (_, opts) => {
      assert.equal(opts.unlimited, true);
      return opts.only ? { rmsDb: -42, peakDb: -24 } : levels;
    };
    const report = await autoMix({ plan: false }, app, only);
    const row = report.stems[0];
    assert.equal(p.mixer[1].vol, 0.8);
    if (reason === 'both') {
      assert.equal(ch.vol, v);
      assert.equal(row.changeDb, 0);
      assert.match(row.note, /unlinked/);
    } else {
      assert.equal(ch.vol, 1);
      assert.equal(row.fader, 'channel');
      assert.equal(row.changeDb, Math.round(400 * Math.log10(1 / v)) / 10);
      assert.match(row.note, /limit/);
    }
  }
});

test('a saturated or linked master reports the achieved level and rejects non-finite audio', async () => {
  const app = project();
  const s = app.store;
  const master = s.project.mixer[0];
  master.vol = 1;
  const low = { rmsDb: -33, peakDb: -20 };
  const max = await autoMix({ plan: false }, app, async () => low);
  assert.equal(max.master.faderChangeDb, 0);
  assert.equal(max.master.peakDb, low.peakDb);
  link(s, 15, -1, { kind: 'mixer', track: 0, param: 'vol' });
  const loud = await autoMix({ plan: false }, app, async () => levels);
  assert.equal(loud.master.faderChangeDb, 0);
  assert.equal(loud.master.peakDb, levels.peakDb);
  assert.match(loud.master.note, /Linked/);
  const before = s.snapshot();
  await assert.rejects(autoMix({}, app, async () => ({ ...levels, peakDb: NaN })), /invalid level/);
  assert.equal(s.snapshot(), before);
});

test('the busiest window includes far-away recordings and active takes isolate by Playlist lane', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  p.mode = 'song';
  const start = 1600000000;
  p.playlist.tracks[0].mixer = 9;
  s.addClip({ type: 'audio', track: 0, start, len: 64 });
  s.addClip({ type: 'audio', track: 1, start, len: 24 });
  s.addClip({ type: 'audio', track: 2, start: 0, len: 80, gain: 2, mute: true });
  const win = busiestWindow(s);
  assert.deepEqual(win, { from: start, to: start + 64 });
  const sources = stemSources(s, win);
  assert.deepEqual(sources.map((o) => o.lane), [0, 1]);
  const copy = stemCopy(s, sources[0]);
  assert.ok(copy.project.channels.every((c) => c.mute));
  assert.deepEqual(copy.project.playlist.clips.map((c) => c.mute), [false, true, true]);
  assert.deepEqual(p.playlist.clips.map((c) => c.mute), [false, false, true]);
  const before = s.snapshot();
  const report = await autoMix({ plan: false }, app, async (_, opts) => {
    assert.equal(opts.from, start);
    return opts.only ? { rmsDb: -46, peakDb: -34 } : levels;
  });
  assert.equal(report.stems[0].playlistTrack, 0);
  assert.equal(report.stems[0].fader, 9);
  assert.ok(p.mixer[9].vol > 0.8);
  assert.equal(report.stems[1].changeDb, 0);
  assert.ok(p.mixer[0].vol < 0.8);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('calibration only uses active sources inside the chosen fractional range', async () => {
  const app = project();
  const s = app.store;
  for (const ch of s.project.channels.slice(1)) s.toggleStep(s.currentPattern, ch.id, 54, true);
  const range = { start: 53.8, end: 59.6 };
  const preview = await autoMix({ range, maxSources: 2, dryRun: true }, app, async (_, opts) => {
    assert.equal(opts.from, range.start);
    assert.equal(opts.to, range.end);
    return levels;
  });
  assert.deepEqual(preview.range, range);
  assert.deepEqual(preview.stems.map((row) => row.channel), [2, 3]);
  assert.equal(preview.skippedSources, 1);
  assert.equal(preview.measuredBars, '5-5');
  assert.equal(s.undoStack.length, 0);
  await assert.rejects(autoMix({ range: { start: 32, end: 32 } }, app), /range/);
  await assert.rejects(autoMix({ range: { start: 0, end: 73 } }, app), /range/);
});

test('a plan lists changed controls, including routes from master, without moving the playback view', async () => {
  const app = project();
  const s = app.store;
  const ch = s.project.channels[0];
  s.project.mode = 'song';
  ch.mixer = 0;
  s.project.mixer[2].pan = 0.52;
  const before = s.snapshot();
  const draft = await prepareMix({ scope: 'pattern' }, app, async (context) => {
    assert.equal(context.store.project.mode, 'pattern');
    return levels;
  });
  assert.equal(draft.report.scope, 'pattern');
  assert.equal(draft.report.calibrated, true);
  const rows = draft.report.changes;
  assert.equal(rows.find((r) => r.channel === ch.id).route.from, 0);
  assert.equal(rows.find((r) => r.track === 2).pan.from, 0.52);
  assert.ok(rows.some((r) => r.sends?.some((send) => send.action === 'add' && send.afterDb < 0)));
  assert.equal(rows.find((r) => r.track === 0).beforeDb, 0);
  assert.equal(s.snapshot(), before);
  draft.commit();
  assert.equal(s.project.mode, 'song');
  assert.throws(draft.verify, /changed/);
  s.undo();
  assert.equal(s.snapshot(), before);
});
