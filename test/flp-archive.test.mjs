import test from 'node:test';
import assert from 'node:assert/strict';
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js/index-native.min.js';
import { readFlpSource, matchFlpSamples, MAX_PACKAGE } from '../src/flpsource.js';
import { FlpLinks } from '../src/flprelink.js';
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

test('relinking preserves manual choices, keeps ambiguity visible and retries only failed audio', async () => {
  const refs = ['A/Kick.wav', 'B/Clap.wav', 'B/Snare.wav', 'A/Pads.wav'];
  const links = new FlpLinks({ channels: refs.map((sample) => ({ sample })) }, new Map([[refs[3], {}]]));
  const files = ['Chosen.wav', 'Kick.wav', 'clap.wav', 'Other/Snare.wav', 'Snares/Snare.wav'].map((filename) => ({
    filename, audio: () => ({ name: filename, data: filename }),
  }));
  assert.throws(() => links.choose(refs[3], files[1]), /No missing/);
  links.choose(refs[0], files[0]);
  assert.equal(links.match(files), 1);
  assert.equal(links.chosen.get(refs[0]), files[0]);
  assert.deepEqual([...links.ambiguous], [refs[2]]);
  const reads = [];
  const engine = { decodeSample: async (name) => {
    reads.push(name);
    return name === 'clap.wav' ? null : { duration: 1 };
  } };
  await assert.rejects(links.ready(engine), /clap.wav/);
  links.choose(refs[1], files[0]);
  links.choose(refs[2], files[4]);
  const resolved = await links.ready(engine);
  assert.equal(resolved.get(refs[0]), resolved.get(refs[1]));
  assert.deepEqual(reads, ['Chosen.wav', 'clap.wav', 'Snares/Snare.wav']);
  links.choose(refs[0], null);
  assert.equal(links.match(files), 1);
  assert.equal(links.chosen.get(refs[0]), files[1]);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(links.ready(engine, cancel.signal), { name: 'AbortError' });
});

test('MCP accepts explicit missing or ambiguous replacements, validates before reading and decodes aliases once', async () => {
  const app = makeApp();
  const archive = await pack([[project, buildFlp()], ['X/clap.wav', clap], ['Y/Clap.wav', kick]]);
  const file = '/home/music/Drums.wav';
  const reads = [];
  app.files.read = async (name) => {
    reads.push(name);
    if (name === path) return archive;
    assert.equal(name, file);
    return kick.buffer;
  };
  const info = await call(app, 'inspect_flp', { path });
  assert.equal(info.missing.length, 1);
  assert.equal(info.ambiguous.length, 1);
  const [a, b] = info.samplePaths.map((reference) => ({ reference, path: file }));
  const before = app.store.snapshot();
  for (const [bad, reason] of [
    [[a, a], /Duplicate/], [[a, { ...b, reference: 'fake' }], /No missing/],
    [[{ ...a, path: 'relative.wav' }], /absolute/], [[{ ...b, path: '/a.osp' }], /audio/],
  ]) {
    assert.match(await callFails(app, 'open_project', { path, sampleFiles: bad }), reason);
  }
  assert.match(await callFails(app, 'open_project', { path: '/a.osp', sampleFiles: [a] }), /Only FL/);
  assert.deepEqual(new Set(reads), new Set([path]));
  const sampleFiles = [a, b];
  app.engine.decodeSample = async () => null;
  assert.match(await callFails(app, 'open_project', { path, sampleFiles }), /decode/);
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.store.samples.size, 0);
  let decodes = 0;
  const buffer = { duration: 1.25 };
  app.engine.decodeSample = async () => { decodes++; return buffer; };
  reads.length = 0;
  const { imported } = await call(app, 'open_project', { path, sampleFiles });
  assert.equal(imported.relinked, 2);
  assert.deepEqual(imported.ambiguous, []);
  assert.deepEqual(imported.missingSamples, []);
  assert.deepEqual(reads, [path, file]);
  assert.equal(decodes, 1);
  assert.equal(app.store.samples.size, 1);
  assert.equal([...app.store.samples.values()][0].buffer, buffer);
});

test('MCP keeps packaged matches and guards edits made while decoding loose FLP samples', async () => {
  const app = makeApp();
  app.written.set(path, await pack(tracks));
  const sampleFiles = (await call(app, 'inspect_flp', { path })).samplePaths.map((reference) => ({ reference, path: '/one.wav' }));
  assert.match(await callFails(app, 'open_project', { path, sampleFiles }), /No missing/);
  app.written.set('/project.flp', buildFlp());
  app.written.set('/one.wav', kick.buffer);
  app.engine.decodeSample = async () => { app.store.project.name = 'Retain this edit'; return { duration: 1 }; };
  assert.match(await callFails(app, 'open_project', { path: '/project.flp', sampleFiles }), /changed/);
  assert.equal(app.store.project.name, 'Retain this edit');
  assert.equal(app.store.samples.size, 0);
});
