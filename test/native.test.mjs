import test from 'node:test';
import assert from 'node:assert/strict';

// Fake the native dialog results and enforce the same one-read access as Files::file_read.
const paths = [
  { name: 'Kick.wav', ref: 'samples/kick.wav', path: '/song/Samples/Kick.wav' },
  { name: 'Snare.wav', ref: 'lost.wav', path: '/song/Snare.wav' },
  { name: 'Kick.wav', ref: 'D:/Kick.wav', path: '/song/Samples/Kick.wav' },
  { name: 'Hat.wav', ref: 'Hat.wav', path: '/song/Hat.wav' },
];
const got = new Set();
let failed = false;
const invoke = async (cmd, args) => {
  if (cmd === 'flp_samples' || cmd === 'sample_open') { got.clear(); return paths; }
  assert.equal(cmd, 'file_read');
  if (got.has(args.path)) throw new Error('File already read');
  got.add(args.path);
  if (failed && args.path === '/song/Snare.wav') throw new Error('File disappeared');
  return new ArrayBuffer(1024);
};
globalThis.window = Object.assign(new EventTarget(), { __TAURI__: { core: { invoke } } });
await import('../src/native.js');
const api = globalThis.window.studioAPI;

test('FLP aliases keep both original references while reading and storing the resolved file once', async () => {
  const result = await api.flpSamples(paths.map((p) => p.ref));
  assert.deepEqual(result.map((s) => s.ref), paths.map((p) => p.ref));
  assert.equal(got.size, 3);
  assert.equal(result[0].data, result[2].data);
});

test('a missing FLP sample leaves the rest playable, while an explicit batch still reports the error', async () => {
  failed = true;
  const result = await api.flpSamples(paths.map((p) => p.ref));
  assert.deepEqual(result.map((s) => s.ref), ['samples/kick.wav', 'D:/Kick.wav', 'Hat.wav']);
  await assert.rejects(api.openSamples(), /File disappeared/);
});
