import { backupRecord, clearRecovery, listBackups, markOffered, readBackup, removeBackup, writeBackup } from './backupstore.js';
import { watchProject } from './projectio.js';
import { backupDialog } from './ui/backups.js';
import { showToast } from './ui/toast.js';

const INTERVAL_MS = 30000;
const SETTING = 'openstudio.historyMinutes';
export const HISTORY_MINUTES = [0, 5, 10, 15];

function historyMinutes() {
  try {
    const value = Number(globalThis.localStorage?.getItem(SETTING));
    if (HISTORY_MINUTES.includes(value)) return value;
  } catch { /* local storage unavailable */ }
  return 0;
}

export function installAutosave(app, opts = {}) {
  const { store } = app;
  const now = opts.now ?? Date.now;
  const choose = opts.choose ?? backupDialog;
  const notify = opts.notify ?? ((text) => {
    if (typeof document !== 'undefined') showToast(text, { timeout: 10000, action: 'Backups', onAction: () => browse() });
  });
  const recoveryKey = 'openstudio-recovery-' + crypto.randomUUID();
  // Hide recoveries still being updated by another open window. Independent
  // keys also isolate writers on platforms without the Web Locks API.
  const locks = typeof window !== 'undefined' ? window.navigator?.locks : null;
  locks?.request(recoveryKey, () => new Promise(() => {})).catch(() => {});

  let last = null;
  let writing = null;
  let pending = false;
  let clearing = Promise.resolve();
  let epoch = 0;
  let error = '';
  let minutes = historyMinutes();
  let nextBackup = now() + minutes * 60000;
  let archived = null;
  let browsing = false;
  const status = (message = '') => {
    if (error !== message) {
      error = message;
      app.toolbar?.refreshProject();
      if (error) notify(message);
    }
    app.emit?.('autosave');
  };

  function setMinutes(value) {
    if (!HISTORY_MINUTES.includes(value)) throw new Error('Unknown backup interval.');
    globalThis.localStorage?.setItem(SETTING, String(value));
    minutes = value;
    nextBackup = now() + minutes * 60000;
  }

  // A flush requested while IndexedDB is busy must resolve only once
  // the newest requested snapshot has also finished writing.
  function save() {
    if (writing) { pending = true; return writing; }
    if (!store.dirty) return Promise.resolve();
    writing = drain();
    return writing;
  }

  async function drain() {
    try {
      do {
        pending = false;
        await writeSnapshot();
      } while (pending && store.dirty);
    } finally { writing = null; }
  }

  async function writeSnapshot() {
    const run = epoch;
    const valid = () => epoch === run;
    try {
      let rec;
      if (!last?.unchanged() || last.path !== store.filePath) {
        const unchanged = watchProject(store);
        rec = backupRecord(store, now());
        const item = await writeBackup(recoveryKey, rec, 'recovery', '', valid);
        if (!valid()) return;
        last = { unchanged, path: rec.filePath, item };
      }
      status();
      if (minutes && now() >= nextBackup && archived !== last.item) {
        nextBackup = now() + minutes * 60000;
        try {
          // If nothing changed since the last tick, reuse its timestamp.
          rec ??= backupRecord(store, last.item.time);
          await writeBackup('auto-' + crypto.randomUUID(), rec, 'auto', '', valid);
          if (valid()) archived = last.item;
        } catch (err) {
          if (valid()) notify('Automatic history skipped. ' + err.message);
        }
      }
    } catch (err) {
      if (valid()) {
        console.warn('Autosave failed', err);
        status('Autosave failed. Save your project to a file now.');
      }
    }
  }

  function discard() {
    const run = ++epoch;
    last = archived = null;
    pending = false;
    status();
    nextBackup = now() + minutes * 60000;
    clearing = clearRecovery(recoveryKey).catch(() => {
      if (epoch === run) status('Could not clear this recovery copy. It may appear again at startup.');
    });
    return clearing;
  }

  const flush = () => { if (store.dirty) return save(); };
  const timer = setInterval(save, INTERVAL_MS);
  timer.unref?.();
  store.on('project-saved', discard);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  }

  async function list() {
    const rows = await listBackups();
    const active = new Set([recoveryKey]);
    if (locks?.query) {
      try { for (const lock of (await locks.query()).held) active.add(lock.name); } catch { /* optional */ }
    }
    return rows.filter((r) => !active.has(r.key)).sort((a, b) => b.time - a.time);
  }

  async function browse(startup = false) {
    if (browsing) return;
    browsing = true;
    try {
      const session = store.session;
      const rows = await list();
      const fresh = rows.filter((r) => r.kind === 'recovery' && !r.offered);
      if (startup && (!fresh.length || session !== store.session || store.dirty || app.transport.recording)) return;
      const item = await choose(app, api, startup ? fresh : rows, startup);
      // Even on a full disk, a failure to quiet the next prompt must not
      // prevent the user from opening the only copy that could be saved.
      if (fresh.length) await markOffered(fresh).catch(() => {});
      if (!item) return;
      const rec = await readBackup(item);
      if (store.session !== session) throw new Error('The active project changed. Reopen Project backups to continue.');
      if (!rec?.project && !rec?.text) throw new Error('The stored project is missing.');
      await app.actions.openBackup(rec);
    } catch (err) {
      console.warn('Could not open backup', err);
      notify('Could not open backup. ' + err.message);
    } finally {
      browsing = false;
    }
  }

  const api = {
    save, discard, flush, whenCleared: () => clearing, offerRecovery: () => browse(true),
    list, browse, remove: removeBackup, setMinutes, intervals: HISTORY_MINUTES,
    keep(label = '') { return writeBackup('kept-' + crypto.randomUUID(), backupRecord(store, now()), 'manual', label); },
    get minutes() { return minutes; },
    get error() { return error; },
    get lastSaved() { return last?.item.time ?? null; },
  };
  return api;
}
