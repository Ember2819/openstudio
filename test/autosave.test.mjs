// Autosave reliability: interval writes, edits landing during a write, records discarded mid-write
// (project saved or replaced), failed writes, and recovery — all against a fake IndexedDB and fake timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { installAutosave } from '../src/autosave.js';

const KEY = 'current';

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
                ops.push(() => { data.set(key, structuredClone(value)); putCount++; r.result = key; r.onsuccess?.(r); });
                return r;
              },
              delete: (key) => {
                const r = mkRequest();
                ops.push(() => { data.delete(key); r.result = undefined; r.onsuccess?.(r); });
                return r;
              },
            });
            const t = { error: null, oncomplete: null, onerror: null, onabort: null, objectStore };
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

function setup(t) {
  const fake = fakeIndexedDB();
  globalThis.indexedDB = fake;
  t.mock.timers.enable({ apis: ['setInterval'] });
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const store = new Store();
  const autosave = installAutosave({ store, transport: { stop() {} } });
  return { fake, store, autosave, warn, error };
}

function installFor(store, confirmDialog) {
  return installAutosave({ store, transport: { stop() {} } }, { confirmDialog });
}

test('an interval tick writes dirty work once, with the project, samples, name and file path', async (t) => {
  const { fake, store } = setup(t);
  const sampleId = store.addSample('kick.wav', new ArrayBuffer(4));
  edit(store);
  t.mock.timers.tick(30000);
  await settle();

  const rec = fake.get(KEY);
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
  assert.equal(fake.has(KEY), false);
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
  assert.equal(fake.get(KEY).project, store.snapshot(), 'the record holds the newest state');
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
  assert.equal(fake.has(KEY), false, 'the finishing write did not resurrect the record');

  // the project is dirty again with the same content (e.g. the user undid back past the save):
  // the record must be written even though the write that was discarded had the same snapshot
  store.dirty = true;
  autosave.save();
  await settle();
  assert.equal(fake.has(KEY), true, 'a fresh record is written');
  assert.equal(fake.get(KEY).project, store.snapshot());
});

test('saving a project clears the record and a clean store writes nothing after it', async (t) => {
  const { fake, store } = setup(t);
  edit(store);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.has(KEY), true);

  store.dirty = false; // what a save does before announcing it (state.js / actions.js)
  store.emit('project-saved');
  await settle();
  assert.equal(fake.has(KEY), false);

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
  assert.equal(fake.has(KEY), false);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'Autosave failed' && c.arguments[1] instanceof Error));

  // a full disk aborts the transaction without an error event: the rejection must still be an Error
  fake.fail(null);
  edit(store);
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.has(KEY), false);
  assert.ok(warn.mock.calls.every((c) => c.arguments[1] instanceof Error), 'no null is warned about');

  // the work is not lost: the next tick writes it
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(fake.has(KEY), true);
  assert.equal(fake.get(KEY).project, store.snapshot());
});

test('flush writes unsaved work at once, and nothing when the project is clean', async (t) => {
  const { fake, store, autosave } = setup(t);
  autosave.flush();
  await settle();
  assert.equal(fake.stats().puts, 0);

  edit(store);
  autosave.flush();
  await settle();
  assert.equal(fake.get(KEY).project, store.snapshot());
});

test('recovery loads the record, keeps the file path and samples, and marks the project unsaved', async (t) => {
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
  const autosave = installFor(store, async (title, message, ok) => {
    asked = { title, message, ok };
    return true;
  });
  await autosave.offerRecovery();

  assert.equal(asked.title, 'Recover unsaved work?');
  assert.match(asked.message, /Night Song/);
  assert.equal(store.dirty, true, 'the recovered work is still unsaved');
  assert.equal(store.filePath, '/music/night-song.osp');
  assert.equal(JSON.stringify(store.project), JSON.stringify(source.project));
  const s = store.samples.get(sampleId);
  assert.equal(s.name, 'kick.wav');
  assert.equal(s.data.byteLength, 8);
});

test('declining recovery clears the record and leaves the store alone', async (t) => {
  const { fake } = setup(t);
  fake.data.set(KEY, { time: 1700000000000, name: 'x', filePath: null, project: new Store().snapshot(), samples: [] });
  const store = new Store();
  const autosave = installFor(store, async () => false);
  await autosave.offerRecovery();
  await settle();
  assert.equal(fake.has(KEY), false, 'the record is gone');
  assert.equal(store.dirty, false);
  assert.equal(store.project.channels.length, 4, 'nothing was loaded');
});

test('a record that no longer parses is discarded instead of asked about again', async (t) => {
  const { fake, error } = setup(t);
  fake.data.set(KEY, { time: 1700000000000, name: 'x', filePath: null, project: '{oops', samples: [] });
  const store = new Store();
  const autosave = installFor(store, async () => true);
  await autosave.offerRecovery();
  await settle();
  assert.equal(error.mock.calls.some((c) => c.arguments[0] === 'Could not recover autosave'), true);
  assert.equal(fake.has(KEY), false);
  assert.equal(store.dirty, false);
  assert.equal(store.project.channels.length, 4);
});

test('recovery still loads the text-form records written by an older version', async (t) => {
  const { fake } = setup(t);
  const source = new Store();
  source.project.name = 'Old Song';
  fake.data.set(KEY, { time: 1700000000000, name: 'Old Song', filePath: '/x/old.osp', text: source.serialize() });
  const store = new Store();
  const autosave = installFor(store, async () => true);
  await autosave.offerRecovery();
  assert.equal(store.project.name, 'Old Song');
  assert.equal(store.filePath, '/x/old.osp');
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
