import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePreview } from '../src/agent/tools/render.js';
import { AudioResult } from '../src/agent/helpers.js';
import { runTool } from '../src/agent/index.js';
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

test('audio previews use absolute steps, include the actual tail and stay independent of analysis and file format', async () => {
  const app = makeApp();
  app.store.project.bpm = 120;
  const opts = { dryRun: true, scope: 'pattern', sampleRate: 48000, range: { start: 4, end: 10 },
    tailMode: 'leave', tail: 0.5, fromStep: 5, toStep: 7, path: '/work/audio.mp3', audioPreview: { startStep: 6.5 } };
  const { ok, value, wav } = await runTool(app, 'render_audio', opts);
  assert.equal(ok, true);
  assert.equal(wav, undefined);
  assert.equal(app.written.size, 0);
  assert.equal(value.output.format, 'mp3');
  assert.deepEqual(value.audioPreview, {
    startStep: 6.5, startFrame: 15000, frames: 45000, seconds: 0.9375,
    sampleRate: 48000, bits: 16, channels: 2, mimeType: 'audio/wav', bytes: 180044,
  });
  for (const tailMode of ['cut', 'wrap']) {
    const region = await call(app, 'render_audio', { ...opts, tailMode, audioPreview: {} });
    assert.equal(region.audioPreview.frames, 36000);
    assert.equal(region.audioPreview.startStep, 4);
  }
  for (const audioPreview of [{ seconds: 0 }, { seconds: 10.1 }, { startStep: 10 }, { startStep: 3.99 }, { path: 'x' }]) {
    assert.match(await callFails(app, 'render_audio', { ...opts, audioPreview }), /audioPreview/);
  }
});

test('the audio attachment is opt-in and a failed call cannot publish a partial WAV', async () => {
  const app = makeApp();
  const source = [Float32Array.of(0, 1, -1, 0), Float32Array.of(0, 0.5, -0.25, 0)];
  const buffer = { sampleRate: 8000, getChannelData: (c) => source[c] };
  const region = { startFrame: 1, frames: 2 };
  const tools = [{ name: 'audio', inputSchema: {}, async run(a, context) {
    const wav = a.attach && await encodePreview(buffer, region, context.signal);
    if (a.fail) throw new RangeError('Cancelled');
    return wav ? new AudioResult({ wav: 'text' }, wav) : { wav: 'text' };
  } }];
  const call = (args) => runTool(app, 'audio', args, tools);
  assert.deepEqual(await call({}), { ok: true, value: { wav: 'text' } });
  const result = await call({ attach: true });
  const data = Buffer.from(result.wav, 'base64');
  assert.deepEqual(result.value, { wav: 'text' });
  assert.equal(data.length, 52);
  assert.deepEqual([44, 46, 48, 50].map((i) => data.readInt16LE(i)), [32767, 16384, -32768, -8192]);
  assert.deepEqual(await call({ attach: true, fail: true }), { ok: false, error: 'Cancelled' });
  await assert.rejects(encodePreview(buffer, region, AbortSignal.abort()), { name: 'AbortError' });
});
