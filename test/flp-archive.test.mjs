import test from 'node:test';
import assert from 'node:assert/strict';
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js/index-native.min.js';
import { readFlpSource, matchFlpSamples, MAX_PACKAGE } from '../src/flpsource.js';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { buildFlp, ev, item, utf16, withEvents } from './flp-fixture.mjs';

async function pack(entries, level = 6) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level });
  for (const [name, bytes] of entries) await zip.add(name, new Uint8ArrayReader(bytes));
  return zip.close();
}

const kick = new Uint8Array([9, 2, 87, 25, 93, 3, 0, 4, 54, 18]);
const clap = new Uint8Array([21, 3, 4, 76, 24]);
const project = 'One/Night.FLP';
const tracks = [[project, buildFlp()], ['One/KICKS/big KICK.wav', kick], ['Other/Big Kick.wav', clap], ['One/Clap.WAV', clap]];
const path = '/music/Session.ZIP';

test('zipped FLP reads only referenced files and handles both deflated desktop bytes and dropped blobs', async () => {
  for (const level of [0, 5]) {
    const bytes = await pack([...tracks, ['__MACOSX/._Night.FLP', kick], ['cover.png', kick]], level);
    const input = level ? new Blob([bytes]) : bytes;
    const r = await readFlpSource(input, path);
    assert.equal(r.entry, project);
    assert.equal(r.flp.title, 'Night Drive');
    assert.equal(r.matched, 2);
    assert.deepEqual(r.missing, []);
    const [a, b] = [...r.samples.values()];
    assert.deepEqual(new Uint8Array(a.data), kick);
    assert.deepEqual(new Uint8Array(b.data), clap);
    const inspect = await readFlpSource(input, path, { inspect: true });
    assert.equal(inspect.matched, r.matched);
    assert.equal(inspect.samples, undefined);
  }
});

test('sample matching prefers trailing folders, preserves ambiguity, and never picks by archive order', () => {
  const audio = ['One/Perc/café.wav', 'Two/Drums/Café.wav', 'One/left/a.wav', 'One/right/a.wav'].map((filename) => ({ filename }));
  const refs = ['C:\\Kit\\Drums\\cafe\u0301.wav', 'Café.wav', 'A.WAV', 'lost.wav'];
  for (const list of [audio, [...audio].reverse()]) {
    const r = matchFlpSamples(refs, project, list);
    assert.equal(r.matches.get(refs[0]), audio[1]);
    assert.equal(r.matches.get(refs[1]), audio[0]);
    assert.deepEqual(r.ambiguous, ['A.WAV']);
    assert.deepEqual(r.missing, ['lost.wav']);
  }
});

test('a package with multiple projects accepts an explicit choice, including cancellation and read-only listing', async () => {
  const input = await pack([...tracks, ['Two/Other.flp', buildFlp(200)]]);
  const r = await readFlpSource(input, path, { inspect: true });
  assert.deepEqual(r.entries, [project, 'Two/Other.flp']);
  assert.equal(r.flp, undefined);
  await assert.rejects(readFlpSource(input, path), /archiveEntry/);
  await assert.rejects(readFlpSource(input, path, { entry: 'unknown.flp' }), /Found 0/);
  assert.equal(await readFlpSource(input, path, { chooseEntry: async () => null }), null);
  const picked = await readFlpSource(input, path, { chooseEntry: async (names) => names[1] });
  assert.equal(picked.flp.arrangements[0].items[1].track, 200);
});

test('stored audio is checked on import but a damaged unreferenced file never blocks the project', async () => {
  const bytes = await pack(tracks, 0);
  const index = Buffer.from(bytes).indexOf(kick);
  assert.ok(index > 0);
  bytes[index] ^= 0xff;
  await assert.rejects(readFlpSource(bytes, path), /Big Kick.wav/i);
  const unused = await pack([[project, buildFlp()], ['noise.wav', kick]], 0);
  unused[Buffer.from(unused).indexOf(kick)] ^= 0xff;
  const parsed = await readFlpSource(unused, path);
  assert.equal(parsed.matched, 0);
  assert.equal(parsed.missing.length, 2);
});

test('unusable ZIPs, stale archive options and cancelled imports fail clearly', async () => {
  const bytes = await pack([['notes.txt', kick]]);
  await assert.rejects(readFlpSource(bytes, path), /no FL Studio project/);
  await assert.rejects(readFlpSource({ size: MAX_PACKAGE + 1 }, path), /1 GiB/);
  await assert.rejects(readFlpSource(buildFlp(), 'regular.flp', { entry: project }), /only available/);
  const abort = new AbortController();
  const input = await pack(tracks);
  await assert.rejects(readFlpSource(input, path, { signal: abort.signal, progress: () => abort.abort() }), { name: 'AbortError' });
});

test('MCP can inspect and open a chosen packaged arrangement without consulting host sample paths', async () => {
  const app = makeApp();
  const other = withEvents(buildFlp(), ev(99, 1), ev(241, utf16('Radio')), ev(233, item({ pos: 120, len: 240, track: 470, pattern: 1 })));
  const input = await pack([...tracks, ['Radio.flp', other]]);
  const reads = [];
  app.files.read = async (file) => { reads.push(file); return input; };
  const opts = { path, archiveEntry: 'Radio.flp' };
  app.store.dirty = true;
  const before = app.store.snapshot();
  const listing = await call(app, 'inspect_flp', { path });
  assert.equal(listing.chooseArchiveEntry, true);
  assert.equal(listing.entries.length, 2);
  const meta = await call(app, 'inspect_flp', opts);
  assert.equal(meta.arrangements[1].name, 'Radio');
  assert.equal(meta.arrangements[1].clips, 1);
  assert.equal(meta.matched, 2);
  assert.match(await callFails(app, 'open_project', opts), /unsaved/);
  assert.match(await callFails(app, 'open_project', { ...opts, force: true, arrangement: 3 }), /arrangement/);
  assert.equal(app.store.snapshot(), before);
  const r = await call(app, 'open_project', { ...opts, force: true, arrangement: 1 });
  assert.equal(r.imported.archiveEntry, opts.archiveEntry);
  assert.equal(r.imported.arrangementName, 'Radio');
  assert.equal(r.imported.clips, 1);
  assert.equal(app.store.project.playlist.clips[0].track, 470);
  assert.equal(app.store.samples.size, 2);
  assert.deepEqual(new Set(reads), new Set([path]));
  assert.equal(app.store.filePath, null);
  assert.ok(app.store.dirty);
});

test('an edit during package loading or an invalid archive leaves the current work intact', async () => {
  const app = makeApp();
  const input = await pack(tracks);
  app.files.read = async () => { app.store.project.bpm = 117; return input; };
  assert.match(await callFails(app, 'open_project', { path }), /changed/);
  assert.equal(app.store.project.bpm, 117);
  assert.equal(app.store.samples.size, 0);
  const before = app.store.snapshot();
  app.files.read = async () => kick;
  await callFails(app, 'open_project', { path });
  assert.equal(app.store.snapshot(), before);
  await callFails(app, 'open_project', { path: '/file.osp', arrangement: 1 });
});
