import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { fileName, SampleLibrary } from '../src/samplelibrary.js';

function library() {
  let reads = 0, decodes = 0, delay = null;
  const folders = ['/packs', '/sessions/packs'];
  const entry = (path, dir = false) => ({ path, name: fileName(path), dir });
  const dirs = new Map([
    ['/packs', [entry('/packs/drums', true), entry('/packs/gone', true), entry('/packs/hit.wav')]],
    ['/packs/drums', [entry('/packs/drums/hat 2.wav'), entry('/packs/drums/hat 10.wav')]],
    ['/sessions/packs', [entry('/sessions/packs/hit.wav')]],
  ]);
  const listings = [];
  const lib = new SampleLibrary({
    folders: async () => folders,
    add: async () => [...folders, '/packs/drums'],
    remove: async (path) => folders.filter((d) => path !== d),
    list: async (path) => {
      listings.push(path);
      await delay;
      if (!dirs.has(path)) throw new Error('Directory unavailable');
      return dirs.get(path);
    },
    read: async () => { const id = ++reads; await delay; return { byteLength: 16 * 1024 * 1024, id }; },
  }, {
    decodeSample: async ({ id }) => { decodes++; return { id, numberOfChannels: 2, length: 4 * 1024 * 1024 }; },
  });
  const pause = () => {
    let done;
    delay = new Promise((resolve) => { done = resolve; });
    return done;
  };
  return { lib, listings, pause, dirs, counts: () => [reads, decodes] };
}

test('search discovers unopened directories once, reports unreadable folders, and does not read audio', async () => {
  const { lib, listings, counts } = library();
  assert.equal(fileName('Q:\\Music\\Kit\\'), 'Kit');
  await lib.ready;
  assert.deepEqual(listings, []);
  const [a, b] = await Promise.all([lib.scan(), lib.scan()]);
  assert.equal(a, b);
  assert.deepEqual(a.files.map((e) => e.path), ['/packs/hit.wav', '/sessions/packs/hit.wav', '/packs/drums/hat 2.wav', '/packs/drums/hat 10.wav']);
  assert.equal(a.files[2].parent, 'packs / drums');
  assert.deepEqual(a.errors, ['/packs/gone']);
  assert.equal((await lib.scan()).files, a.files);
  assert.equal(listings.length, 4);
  assert.deepEqual(counts(), [0, 0]);
  await lib.change('add');
  const reload = await lib.scan();
  assert.equal(reload.files.length, 4, 'overlapping roots do not duplicate files');
  assert.notEqual(reload.revision, a.revision);
  await lib.change('remove', '/packs');
  assert.deepEqual((await lib.scan()).files.map((f) => f.path), ['/sessions/packs/hit.wav']);
});

test('a scan cancellation reuses the completed reads and stops before descending', async () => {
  const { lib, listings, pause } = library();
  await lib.ready;
  const resume = pause();
  const controller = new AbortController();
  const scan = lib.scan({ signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  resume();
  await assert.rejects(scan, { name: 'AbortError' });
  assert.equal(listings.length, 2);
  assert.equal((await lib.scan()).files.length, 4);
  assert.equal(listings.length, 4);
});

test('refresh prevents pending folder and audio results from entering the new cache', async () => {
  const { lib, pause } = library();
  await lib.ready;
  const resume = pause();
  const pending = [lib.list('/packs'), lib.list('/packs'), lib.decoded.read('/packs/hit.wav')];
  const file = lib.audioFile('/packs/hit.wav');
  lib.refresh();
  const next = lib.list('/packs');
  resume();
  const results = await Promise.allSettled(pending);
  assert.ok(results.every((r) => r.status === 'rejected'));
  assert.throws(() => file.arrayBuffer(), { name: 'AbortError' });
  assert.equal(lib.dirs.get('/packs'), await next);
  assert.equal(lib.decoded.get('/packs/hit.wav'), undefined);
  assert.equal((await lib.decoded.read('/packs/hit.wav')).id, 2);
});

test('a double click and preview share a read and decoding obeys a byte budget', async () => {
  const { lib, counts } = library();
  await lib.ready;
  const file = lib.audioFile('one');
  const [a, b, c] = await Promise.all([file.arrayBuffer(), lib.decoded.read('one'), lib.decoded.read('one')]);
  assert.equal(a.id, b.id);
  assert.equal(b, c);
  assert.equal(file.buffer, b);
  assert.deepEqual(counts(), [1, 1]);
  await lib.decoded.read('two');
  await lib.decoded.read('three');
  assert.equal(lib.data.get('one'), undefined);
  assert.equal(lib.decoded.get('one'), undefined);
  assert.ok(lib.decoded.get('two'));
  assert.deepEqual(counts(), [3, 3]);
  lib.refresh();
  const replacement = await lib.decoded.read('three');
  assert.equal(replacement.id, 4);
  assert.deepEqual(counts(), [4, 4]);
});

test('MCP pages from the project into unopened folders and refuses stale or invalid lookups', async () => {
  const app = makeApp();
  const { lib, counts } = library();
  app.browser = { library: lib };
  const id = app.store.addSample('Hát 1.wav', new ArrayBuffer(16));
  const before = app.store.snapshot();
  const search = (args) => call(app, 'search_samples', args);
  const error = (args) => callFails(app, 'search_samples', args);
  const first = await search({ query: 'hat', limit: 2 });
  assert.deepEqual(first.samples.map((v) => v.name), ['Hát 1.wav', 'hat 2.wav']);
  assert.equal(first.samples[0].id, id);
  assert.equal(first.samples[1].path, '/packs/drums/hat 2.wav');
  assert.equal(first.unreadableFolders, 1);
  assert.equal(first.page.total, 3);
  const more = { query: 'hat', offset: first.page.nextOffset, expectedRevision: first.revision, expectedFolderRevision: first.folderRevision };
  const next = await search(more);
  assert.equal(next.page.nextOffset, null);
  assert.equal(next.samples[0].name, 'hat 10.wav');
  assert.equal((await search({ scope: 'folders', query: 'dr*ms NOT "hat 10"' })).page.total, 1);
  assert.match(await error({ ...more, refresh: true }), /start/);
  await search({ scope: 'folders', refresh: true });
  assert.match(await error(more), /folder revision/);
  assert.deepEqual(counts(), [0, 0]);
  assert.equal(app.store.snapshot(), before);
  app.store.project.name = 'Changed';
  assert.match(await error(more), /Project revision/);
  assert.match(await error({ limit: 0 }), /limit/);
});
