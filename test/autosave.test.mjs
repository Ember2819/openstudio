// Autosave reliability: interval writes, edits landing during a write, records discarded mid-write
// (project saved or replaced), failed writes, and recovery — all against a fake IndexedDB and fake timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions } from '../src/actions.js';
import { backupRecord, listBackups, readBackup, removeBackup, writeBackup, AUTO_COUNT } from '../src/backupstore.js';
import { Store } from '../src/state.js';
import { installAutosave } from '../src/autosave.js';

const KEY = 'current'; // legacy recovery key

/**
 * A tiny in-memory IndexedDB that behaves like the real one where autosave cares:
 * requests complete asynchronously, transactions run one at a time in the order they were
 * created, values are structured-cloned in and out, and a transaction can be made to fail
 * (with an error, or by aborting with none — what a full disk does). The pump can be paused
 * to hold a transaction in flight while the test does something else.
 */
function fakeIndexedDB() {
  const data = new Map();
  let failNext; // one-shot: the error for the next transaction (null = abort without an error event)
  let paused = false;
  let pumping = false;
  let doneCount = 0;
  let putCount = 0;
  const queue = [];

  const mkRequest = () => ({ result: undefined, error: null, onsuccess: null, onerror: null });

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length && !paused) {
        const job = queue.shift();
        await job();
        doneCount++;
        await null; // a beat between transactions, like the real task boundary
      }
    } finally {
      pumping = false;
    }
  }

  const api = {
    data,
    pause: () => { paused = true; },
    resume: () => { paused = false; queueMicrotask(pump); },
    fail: (err) => { failNext = err; },
    pendingCount: () => queue.length,
    current: () => [...data].find(([key]) => key.startsWith('openstudio-recovery-'))?.[1],
    stats: () => ({ done: doneCount, puts: putCount }),
    get: (key) => data.get(key),
    has: (key) => data.has(key),

    open() {
      const req = mkRequest();
      queueMicrotask(() => {
        req.result = {
          close() {},
          transaction() {
            const ops = []; // every transaction runs the requests made on it, in order
            const objectStore = () => ({
              get: (key) => {
                const r = mkRequest();
                ops.push(() => { r.result = structuredClone(data.get(key)); r.onsuccess?.(r); });
                return r;
              },
              put: (value, key) => {
                const r = mkRequest();
                ops.push(() => { data.set(key, structuredClone(value)); if (key !== 'backup-index') putCount++; r.result = key; r.onsuccess?.(r); });
                return r;
              },
              delete: (key) => {
                const r = mkRequest();
                ops.push(() => { data.delete(key); r.result = undefined; r.onsuccess?.(r); });
                return r;
              },
            });
            const t = { abort() { t.error = new Error('aborted'); }, error: null, oncomplete: null, onerror: null, onabort: null, objectStore };
            queue.push(async () => {
              if (failNext !== undefined) {
                t.error = failNext;
                failNext = undefined;
                t.onerror?.(t);
                t.onabort?.(t);
                return;
              }
              for (const op of ops) {
                try { op(); } catch (err) { t.error ??= err; }
              }
              if (t.error) { t.onerror?.(t); t.onabort?.(t); return; }
              t.oncomplete?.(t);
            });
            // IndexedDB waits for the caller to register requests and transaction listeners.
            queueMicrotask(pump);
            return t;
          },
        };
        req.onsuccess?.(req);
      });
      return req;
    },
  };
  return api;
}

/** Runs out every pending microtask (transaction callbacks included) before continuing. */
const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

/** An edit the way the app makes them: change something, then mark the project unsaved. */
function edit(store) {
  const id = store.project.channels[0].id;
  store.checkpoint();
  store.toggleStep(store.currentPattern, id, store.currentPattern.notes[id]?.length ?? 0, true);
}

function setup(t, options) {
  const fake = fakeIndexedDB();
  globalThis.indexedDB = fake;
  t.mock.timers.enable({ apis: ['setInterval'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const store = new Store();
  const autosave = installAutosave({ store, transport: { stop() {} } }, options);
  return { fake, store, autosave, warn };
}

function installFor(store, choose, notify) {
  const app = { store, transport: { stop() {} } };
  app.actions = createActions(app);
  app.autosave = installAutosave(app, { choose, notify });
  return app.autosave;
}

test('an interval tick writes dirty work once, with the project, samples, name and file path', async (t) => {
  const { fake, store } = setup(t);
  const sampleId = store.addSample('kick.wav', new ArrayBuffer(4));
  edit(store);
  t.mock.timers.tick(30000);
  await settle();

  const rec = fake.current();
  assert.ok(rec, 'the record is there');
  assert.equal(typeof rec.project, 'string');
  assert.equal(rec.project, store.snapshot());
  assert.equal(rec.name, 'Untitled');
  assert.equal(rec.filePath, null);
  assert.equal(rec.time > 0, true);
  assert.equal(rec.samples.length, 1);
  assert.equal(rec.samples[0].id, sampleId);
  assert.equal(rec.samples[0].name, 'kick.wav');
  assert.deepEqual(rec.samples[0].data, new ArrayBuffer(4));

  // nothing changed: the next tick writes nothing
  const puts = fake.stats().puts;
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.stats().puts, puts);

  // an edit is written by the next tick
  edit(store);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.stats().puts, puts + 1);
});

test('a clean start writes nothing', async (t) => {
  const { fake } = setup(t);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(!!fake.current(), false);
});

test('an edit made while a write is in flight is saved right after it, not a full interval later', async (t) => {
  const { fake, store } = setup(t);
  fake.pause();
  edit(store);
  t.mock.timers.tick(30000); // the write starts and stays in flight
  await settle();
  assert.equal(fake.pendingCount(), 1, 'the write is queued but not run');

  edit(store); // more edits land while the record is being written
  t.mock.timers.tick(30000); // the tick lands mid-write and must not be dropped
  fake.resume();
  await settle();

  assert.equal(fake.stats().puts, 2, 'both the in-flight write and the follow-up ran');
  assert.equal(fake.current().project, store.snapshot(), 'the record holds the newest state');
});

test('a flush during a slow autosave waits for the newly requested snapshot', async (t) => {
  const { fake, store, autosave } = setup(t);
  fake.pause();
  edit(store);
  const first = autosave.save();
  edit(store);
  let finished = false;
  const latest = autosave.flush().then(() => { finished = true; });
  await settle();
  assert.equal(finished, false);
  assert.equal(fake.pendingCount(), 1);
  fake.resume();
  await latest;
  assert.equal(fake.current().project, store.snapshot());
  assert.equal(fake.stats().puts, 2);
  await first;
});

test('a record discarded while its write is in flight (project saved or replaced) stays gone and does not block the next save', async (t) => {
  const { fake, store, autosave } = setup(t);
  fake.pause();
  edit(store);
  autosave.save(); // write in flight
  await settle();

  store.emit('project-saved'); // the user saved: the record is discarded, its clear queues behind the write
  await settle();
  assert.equal(fake.pendingCount(), 2);
  fake.resume();
  await settle();
  assert.equal(!!fake.current(), false, 'the finishing write did not resurrect the record');

  // the project is dirty again with the same content (e.g. the user undid back past the save):
  // the record must be written even though the write that was discarded had the same snapshot
  store.dirty = true;
  autosave.save();
  await settle();
  assert.equal(!!fake.current(), true, 'a fresh record is written');
  assert.equal(fake.current().project, store.snapshot());
});

test('saving a project clears the record and a clean store writes nothing after it', async (t) => {
  const { fake, store } = setup(t);
  edit(store);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(!!fake.current(), true);

  store.dirty = false; // what a save does before announcing it (state.js / actions.js)
  store.emit('project-saved');
  await settle();
  assert.equal(!!fake.current(), false);

  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.stats().puts, 1, 'no new write while the project is clean');
});

test('a failed write keeps the work unsaved, warns with an Error, and retries on the next tick', async (t) => {
  const { fake, store, warn } = setup(t);
  edit(store);

  fake.fail(new Error('disk full'));
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(!!fake.current(), false);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'Autosave failed' && c.arguments[1] instanceof Error));

  // a full disk aborts the transaction without an error event: the rejection must still be an Error
  fake.fail(null);
  edit(store);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(!!fake.current(), false);
  assert.ok(warn.mock.calls.every((c) => c.arguments[1] instanceof Error), 'no null is warned about');

  // the work is not lost: the next tick writes it
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(!!fake.current(), true);
  assert.equal(fake.current().project, store.snapshot());
});

test('flush writes unsaved work at once, and nothing when the project is clean', async (t) => {
  const { fake, store, autosave } = setup(t);
  autosave.flush();
  await settle();
  assert.equal(fake.stats().puts, 0);

  edit(store);
  autosave.flush();
  await settle();
  assert.equal(fake.current().project, store.snapshot());
});

test('recovery opens an unsaved copy with original samples and keeps the source file path on the backup', async (t) => {
  const { fake } = setup(t);
  const source = new Store();
  source.project.name = 'Night Song';
  source.filePath = '/music/night-song.osp';
  const sampleId = source.addSample('kick.wav', new ArrayBuffer(8));
  fake.data.set(KEY, {
    time: Date.parse('2026-01-02T03:04:05'),
    name: source.project.name,
    filePath: source.filePath,
    project: source.snapshot(),
    samples: [{ id: sampleId, name: 'kick.wav', data: new ArrayBuffer(8) }],
  });

  let asked = null;
  const store = new Store();
  const autosave = installFor(store, async (_app, api, [item], startup) => {
    asked = { item, startup };
    return item;
  });
  await autosave.offerRecovery();
  assert.ok(asked.startup);
  assert.equal(asked.item.name, 'Night Song');
  assert.equal(asked.item.filePath, '/music/night-song.osp');
  assert.equal(store.dirty, true, 'the recovered work is still unsaved');
  assert.equal(store.filePath, null);
  assert.equal(fake.has(KEY), true);
  assert.equal(JSON.stringify(store.project), JSON.stringify(source.project));
  const s = store.samples.get(sampleId);
  assert.equal(s.name, 'kick.wav');
  assert.equal(s.data.byteLength, 8);
});

test('dismissing recovery keeps the record available in File without prompting on every restart', async (t) => {
  const { fake } = setup(t);
  fake.data.set(KEY, { time: 1700000000000, name: 'x', filePath: null, project: new Store().snapshot(), samples: [] });
  const store = new Store();
  let prompts = 0;
  const autosave = installFor(store, async () => { prompts++; return null; });
  await autosave.offerRecovery();
  await settle();
  await autosave.offerRecovery();
  assert.equal(prompts, 1);
  assert.equal(fake.has(KEY), true);
  assert.equal((await autosave.list())[0].offered, true);
  assert.equal(store.dirty, false);
  assert.equal(store.project.channels.length, 4, 'nothing was loaded');
});

test('a damaged record stays available and reports the failure without replacing the current project', async (t) => {
  const { fake } = setup(t);
  fake.data.set(KEY, { time: 1700000000000, name: 'x', filePath: null, project: '{oops', samples: [] });
  const store = new Store();
  let warning;
  const autosave = installFor(store, async (_app, api, [item]) => item, (message) => { warning = message; });
  await autosave.offerRecovery();
  await settle();
  assert.match(warning, /could not open backup/i);
  assert.equal(fake.get(KEY).project, '{oops');
  assert.equal(store.dirty, false);
  assert.equal(store.project.channels.length, 4);
});

test('recovery still loads the text-form records written by an older version', async (t) => {
  const { fake } = setup(t);
  const source = new Store();
  source.project.name = 'Old Song';
  fake.data.set(KEY, { time: 1700000000000, name: 'Old Song', filePath: '/x/old.osp', text: source.serialize() });
  const store = new Store();
  const autosave = installFor(store, async (_app, api, [item]) => item);
  await autosave.offerRecovery();
  assert.equal(store.project.name, 'Old Song');
  assert.equal(store.filePath, null);
  assert.equal(store.dirty, true);
});

test('with no record there is nothing to offer', async (t) => {
  const { fake } = setup(t);
  let asked = 0;
  const store = new Store();
  const autosave = installFor(store, async () => { asked++; return true; });
  await autosave.offerRecovery();
  assert.equal(asked, 0);
  assert.equal(fake.has(KEY), false);
});

test('each window has its own recovery, and a stale directory entry cannot erase a replacement', async (t) => {
  const { store, autosave } = setup(t);
  const secondStore = new Store();
  const second = installFor(secondStore, async () => null);
  edit(store);
  edit(secondStore);
  secondStore.project.name = 'Other window';
  await Promise.all([autosave.save(), second.save()]);
  const all = await listBackups();
  assert.equal(all.length, 2);
  const old = all.find((r) => r.name === 'Other window');
  assert.equal((await autosave.list()).length, 1, 'the live local session is hidden');
  edit(secondStore);
  await second.save();
  await assert.rejects(readBackup(old), /changed/);
  await assert.rejects(removeBackup(old), /changed/);
  await autosave.discard();
  const rows = await listBackups();
  assert.equal(rows.length, 1);
  assert.equal((await readBackup(rows[0])).project, secondStore.snapshot());
  await second.discard();
  assert.deepEqual(await listBackups(), []);
});

test('a changed sample bank is saved even when notes, mixer and project text are unchanged', async (t) => {
  const { store, autosave, fake } = setup(t);
  edit(store);
  const id = store.addSample('take.wav', new Uint8Array([1, 2]).buffer);
  await autosave.save();
  const snap = store.snapshot();
  store.samples.set(id, { name: 'replacement.wav', data: new Uint8Array([3, 4]).buffer });
  assert.equal(store.snapshot(), snap);
  await autosave.save();
  assert.equal(fake.stats().puts, 2);
  assert.deepEqual(new Uint8Array(fake.current().samples[0].data), new Uint8Array([3, 4]));
  store.samples.get(id).buffer = { duration: 1 };
  await autosave.save();
  assert.equal(fake.stats().puts, 2);
});

test('a failed write warns once, clears on success, and never replaces the last good snapshot', async (t) => {
  const messages = [];
  const { store, autosave, fake } = setup(t, { notify: (msg) => messages.push(msg) });
  edit(store);
  await autosave.save();
  const original = fake.current();
  edit(store);
  for (let i = 0; i < 2; i++) {
    fake.fail(new Error('quota'));
    await autosave.save();
    assert.match(autosave.error, /save your project/i);
    assert.equal(fake.current(), original);
  }
  assert.equal(messages.length, 1);
  await autosave.save();
  assert.equal(autosave.error, '');
  assert.equal(fake.current().project, store.snapshot());
});

test('a late recovery read never replaces a project opened or edited at startup', async (t) => {
  const { fake } = setup(t);
  fake.data.set(KEY, backupRecord(new Store()));
  const store = new Store();
  let asked = false;
  const autosave = installFor(store, () => { asked = true; });
  for (const act of [() => store.resetToDefault(), () => edit(store)]) {
    fake.pause();
    const pending = autosave.offerRecovery();
    await settle();
    act();
    fake.resume();
    await pending;
  }
  assert.equal(asked, false);
  assert.equal(store.dirty, true);
  assert.equal((await autosave.list())[0].offered, undefined);
});

test('automatic history is optional, skips unchanged work and never evicts kept or recovery copies', async (t) => {
  let now = 500;
  const { autosave, store } = setup(t, { now: () => now });
  edit(store);
  const copy = await autosave.keep('Original');
  const snap = store.snapshot();
  await autosave.save();
  now += 600000;
  assert.equal(autosave.minutes, 0);
  await autosave.save();
  assert.equal((await listBackups()).length, 2);
  autosave.setMinutes(5);
  assert.throws(() => autosave.setMinutes(1), /interval/);
  now += 300000;
  await autosave.save();
  now += 300000;
  await autosave.save();
  assert.equal((await listBackups()).length, 3);
  for (let i = 0; i < AUTO_COUNT + 2; i++) {
    now += 300000;
    store.project.name = 'Take ' + i;
    await autosave.save();
  }
  const all = await listBackups();
  const auto = all.filter((r) => r.kind === 'auto');
  assert.equal(auto.length, AUTO_COUNT);
  assert.equal(auto.at(-1).name, 'Take 2');
  assert.equal(all.length, AUTO_COUNT + 2);
  assert.equal((await readBackup(copy)).project, snap);
  await autosave.discard();
  assert.equal((await listBackups()).length, AUTO_COUNT + 1);
  await autosave.remove(copy);
  assert.equal((await listBackups()).length, AUTO_COUNT);
});

test('history respects its byte budget and refuses oversized automatic records without losing older copies', async (t) => {
  const { store } = setup(t);
  // Only the byteLength field is needed to exercise the directory accounting.
  const rec = (mib) => ({ ...backupRecord(store), samples: [{ data: { byteLength: mib * 1024 * 1024 } }] });
  await writeBackup('one', rec(180), 'auto');
  await writeBackup('two', rec(95), 'auto');
  assert.deepEqual((await listBackups()).map((r) => r.key), ['two']);
  assert.throws(() => writeBackup('three', rec(260), 'auto'), /256 MiB/);
  assert.deepEqual((await listBackups()).map((r) => r.key), ['two']);
});

test('full storage can block the prompt acknowledgement without blocking recovery itself', async (t) => {
  const { fake } = setup(t);
  const source = new Store();
  source.project.name = 'Before the crash';
  fake.data.set(KEY, backupRecord(source));
  const store = new Store();
  const api = installFor(store, async (app, owner, [selected]) => {
    fake.fail(new Error('quota'));
    return selected;
  });
  await api.offerRecovery();
  await settle();
  assert.equal(store.project.name, source.project.name);
  assert.equal(store.dirty, true);
  assert.equal(fake.has(KEY), true);
});

test('a project switch while a backup picker is open wins over the stale request', async (t) => {
  const { fake } = setup(t);
  fake.data.set(KEY, backupRecord(new Store()));
  const current = new Store();
  let warning;
  const api = installFor(current, async (app, owner, [selected]) => {
    current.resetToDefault();
    current.project.name = 'New project';
    return selected;
  }, (msg) => { warning = msg; });
  await api.browse();
  assert.equal(current.project.name, 'New project');
  assert.match(warning, /active project changed/i);
  assert.equal(current.dirty, false);
});
