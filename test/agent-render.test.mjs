import test from 'node:test';
import assert from 'node:assert/strict';
import { call, callFails, makeApp } from './agent-fixture.mjs';

test('MCP exports can preview a small region of a long arrangement without starting audio', async () => {
  const app = makeApp();
  const { store } = app;
  store.project.bpm = 120;
  store.project.mode = 'pattern';
  store.addClip({ track: 0, start: 12000, pat: store.currentPattern.id, len: 64 });
  store.project.loop = { start: 12008.5, end: 12012.75 };
  const before = store.snapshot();
  const opts = { scope: 'loop', tail: 2, tailMode: 'wrap', bits: 24, sampleRate: 48000, dryRun: true };
  const render = await call(app, 'render_audio', { ...opts, path: '/work/loop.FLAC' });
  assert.deepEqual(render.range, store.project.loop);
  assert.equal(render.frames, 25500);
  assert.equal(render.output.format, 'flac');
  assert.equal(render.output.bits, 24);
  const stems = await call(app, 'export_stems', { ...opts, dir: '/work/', format: 'flac', expectedRevision: render.revision });
  assert.equal(stems.destinations.length, 5);
  assert.equal(stems.destinations[0], '/work/Untitled - Master.flac');
  assert.equal(stems.renderSeconds, render.renderSeconds);
  assert.equal(stems.revision, render.revision);
  assert.equal(app.written.size, 0);
  assert.equal(store.snapshot(), before);
  const tooLong = await callFails(app, 'render_audio', { scope: 'song', dryRun: true, fromStep: 12000 });
  assert.match(tooLong, /900/);
  const narrow = await call(app, 'render_audio', { scope: 'song', range: store.project.loop, fromStep: 12009, dryRun: true });
  assert.equal(narrow.renderSeconds, 2 + Math.round(44100 * 4.25 / 8) / 44100);
});

test('an agent can preview the exact destinations, then require the same selection and audio', async () => {
  const app = makeApp();
  const before = await call(app, 'export_stems', { dryRun: true });
  assert.equal(before.destinations[0], 'Untitled - Master.wav');
  app.store.project.bpm += 1;
  for (const tool of ['export_stems', 'render_audio']) {
    assert.match(await callFails(app, tool, { ...(tool === 'export_stems' ? { dir: '/work' } : {}), expectedRevision: before.revision }), /revision/);
  }
  assert.equal(app.written.size, 0);
});

test('MCP distinguishes the analysis interval, source range, file type and absolute positions', async () => {
  const app = makeApp();
  const opts = { dryRun: true, range: { start: 4, end: 12 } };
  const v = await call(app, 'render_audio', { ...opts, scope: 'pattern', pattern: app.store.currentPattern.name,
    fromStep: 6, toStep: 7, path: '/work/test.mp3', sampleRate: 96000, bitrate: 192 });
  assert.equal(v.steps, 8);
  assert.equal(v.output.fileRate, 44100);
  assert.equal(v.output.bitrate, 192);
  assert.equal(v.sampleRate, 96000);
  for (const [params, problem] of [
    [{ fromStep: 0 }, /analysis interval/], [{ toStep: 3 }, /analysis interval/],
    [{ fromStep: 11, toStep: 10 }, /analysis interval/], [{ scope: 'loop' }, /either/],
    [{ path: '/work/out.wav', bitrate: 320 }, /Bitrate/],
    [{ path: '/work/out.flac', bits: 32 }, /PCM/], [{ path: '/work/out.mp3', dither: true }, /PCM/],
    [{ path: 'out.wav' }, /absolute/], [{ path: '/work/out.txt' }, /extension/], [{ bits: 20 }, /one of/],
    [{ scope: 'song', pattern: 1 }, /scope/], [{ range: { start: 0 } }, /required/],
  ]) assert.match(await callFails(app, 'render_audio', { ...opts, ...params }), problem);
  assert.match(await callFails(app, 'export_stems', {}), /dir/);
});
