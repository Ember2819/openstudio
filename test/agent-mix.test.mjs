import test from 'node:test';
import assert from 'node:assert/strict';
import { autoMix } from '../src/agent/automix.js';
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
    assert.ok(draft.store.project.mixer[0].fx.some(Boolean));
    assert.equal(app.store.undoStack.length, 0);
    observed.push([opts.from, opts.to]);
    return opts.only ? { rmsDb: -38, peakDb: -21 } : levels;
  });
  assert.equal(report.calibrated, true);
  assert.equal(report.measuredBars, '3-6');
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
