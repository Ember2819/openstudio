// Periodic autosave of unsaved work to IndexedDB, and an offer to recover it on the next start.
import { confirmDialog } from './ui/dialog.js';

const DB = 'openstudio';
const STORE = 'autosave';
const KEY = 'current';
const INTERVAL_MS = 30000;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB transaction failed'));
      // a full disk aborts without an error event: reject with something that has a message
      t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

const read = () => tx('readonly', (s) => s.get(KEY));
const write = (rec) => tx('readwrite', (s) => s.put(rec, KEY));
const clear = () => tx('readwrite', (s) => s.delete(KEY));

export function installAutosave(app, opts = {}) {
  const { store } = app;
  const confirm = opts.confirmDialog ?? confirmDialog;
  let last = null; // project snapshot (without samples) that was last written
  let busy = false; // a write is in flight
  let pending = false; // an edit landed while the write was in flight
  let clearing = Promise.resolve();
  let epoch = 0; // bumped by discard: a write started before it must not mark the record as current

  async function save() {
    if (busy) { pending = true; return; }
    if (!store.dirty) return;
    const run = epoch;
    let snap;
    try {
      snap = store.snapshot();
    } catch (err) {
      console.warn('Autosave failed', err);
      return;
    }
    if (snap === last) return;
    busy = true;
    try {
      // samples go in as raw ArrayBuffers (IndexedDB stores them as they are): no base64 of every sample each time
      const samples = [...store.samples].map(([id, s]) => ({ id, name: s.name, data: s.data }));
      await write({ time: Date.now(), name: store.project.name, filePath: store.filePath, project: snap, samples });
      // the record may have been discarded since the write started (project saved or replaced):
      // then it no longer counts as written
      if (run === epoch) last = snap;
    } catch (err) {
      console.warn('Autosave failed', err);
    } finally {
      busy = false;
    }
    // an edit made while the record was being written is saved at once, not a whole interval later
    if (pending) {
      pending = false;
      await save();
    }
  }

  const discard = () => {
    epoch++; // the in-flight write, if any, must not mark the discarded record as current
    last = null;
    pending = false;
    clearing = clear().catch(() => {});
    return clearing;
  };

  /** Best-effort write of what is unsaved right now (used when the window is going away). */
  const flush = () => { if (store.dirty) save(); };

  const timer = setInterval(save, INTERVAL_MS);
  timer.unref?.(); // a Node test process must not be kept alive by the interval (a browser timer is a number)
  // a saved project, a fresh project or an opened file has nothing left to recover
  store.on('project-saved', discard);

  if (typeof window !== 'undefined') {
    // the window can close without another tick: write what is unsaved while it is still possible
    // (best effort — a write still in flight when the process dies cannot commit)
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  }

  async function offerRecovery() {
    let rec;
    try { rec = await read(); } catch { return; }
    if (!rec?.text && !rec?.project) return;
    const when = new Date(rec.time).toLocaleString();
    const ok = await confirm('Recover unsaved work?',
      `OpenStudio found unsaved changes to "${rec.name}" from ${when} (the app was closed or crashed before they were saved).\n\nRecover them now?`,
      'Recover');
    if (!ok) { discard(); return; }
    try {
      app.transport.stop();
      if (rec.project) store.load(rec.project, rec.filePath ?? null, { samples: rec.samples ?? [] });
      else store.load(rec.text, rec.filePath ?? null); // written by an older version
      store.dirty = true; // still unsaved
      store.emit('project');
    } catch (err) {
      console.error('Could not recover autosave', err);
      discard();
    }
  }

  return { save, discard, offerRecovery, flush, whenCleared: () => clearing };
}
