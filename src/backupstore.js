// Keep a small directory beside the actual projects in the original v1 object
// store. Browsing the directory must not read or decode every recorded take.
const INDEX = 'backup-index';
const LEGACY = 'current';
export const AUTO_COUNT = 12;
export const AUTO_MIB = 256;
const AUTO_BYTES = AUTO_MIB * 1024 * 1024;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('openstudio', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('autosave');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function entry(key, rec, kind, label = '') {
  const text = String(rec.project || rec.text || '');
  const samples = Array.isArray(rec.samples) ? rec.samples : [];
  return {
    key, kind, label, version: key === LEGACY ? LEGACY : crypto.randomUUID(),
    name: rec.name || 'Untitled', time: rec.time, filePath: rec.filePath ?? null,
    samples: samples.length, bytes: 2 * text.length + samples.reduce((n, s) => n + (s?.data?.byteLength ?? 0), 0),
  };
}

// Resolve the directory and all changes to its records in one transaction.
// Each window owns one recovery key. A stale selection must never refer to a
// newer write, even if the other window saved within the same millisecond.
async function transaction(write, visit) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction('autosave', write ? 'readwrite' : 'readonly');
      const store = t.objectStore('autosave');
      let value;
      t.oncomplete = () => resolve(value);
      t.onerror = () => reject(t.error ?? new Error('Backup storage failed'));
      t.onabort = () => reject(t.error ?? new Error('Backup storage ran out of space or was interrupted'));
      const use = (rows) => {
        try {
          if (!Array.isArray(rows)) throw new Error('Could not read the backup directory.');
          const result = visit(rows, store);
          if (result?.read) {
            const req = store.get(result.read);
            req.onsuccess = () => { value = req.result; };
          } else value = result;
          if (write) store.put(rows, INDEX);
        } catch (err) {
          reject(err);
          t.abort();
        }
      };
      const index = store.get(INDEX);
      index.onsuccess = () => {
        if (index.result !== undefined) return use(index.result);
        // Older builds wrote a single "current" record. Index it in place.
        const old = store.get(LEGACY);
        old.onsuccess = () => {
          const rec = old.result;
          use(rec?.project || rec?.text ? [entry(LEGACY, rec, 'recovery')] : []);
        };
      };
    });
  } finally {
    db.close();
  }
}

function find(rows, item) {
  const index = rows.findIndex((row) => row.key === item.key && row.version === item.version);
  if (index < 0) throw new Error('This copy has changed or been removed. Reopen Project backups to refresh the list.');
  return index;
}

export function backupRecord(store, time = Date.now()) {
  // Raw buffers avoid re-encoding samples to base64 on every autosave.
  const samples = [...store.samples].map(([id, s]) => ({ id, name: s.name, data: s.data }));
  return { time, name: store.project.name, filePath: store.filePath, project: store.snapshot(), samples };
}

export function writeBackup(key, rec, kind, label, valid = () => true) {
  const item = entry(key, rec, kind, label);
  if (kind === 'auto' && item.bytes > AUTO_BYTES) throw new Error(`This project exceeds the ${AUTO_MIB} MiB limit for automatic history. Save a project file instead.`);
  return transaction(true, (rows, store) => {
    if (!valid()) return;
    const previous = rows.findIndex((row) => row.key === key);
    if (previous >= 0) rows.splice(previous, 1);
    rows.unshift(item);
    if (kind === 'auto') {
      let count = 0, bytes = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.kind !== 'auto') continue;
        bytes += row.bytes;
        if (++count > AUTO_COUNT || bytes > AUTO_BYTES) {
          store.delete(row.key);
          rows.splice(i--, 1);
        }
      }
    }
    store.put(rec, key);
    return item;
  });
}

export const listBackups = () => transaction(false, (rows) => rows);
export const readBackup = (item) => transaction(false, (rows) => ({ read: rows[find(rows, item)].key }));

export const removeBackup = (item) => transaction(true, (rows, store) => {
  rows.splice(find(rows, item), 1);
  store.delete(item.key);
});

export const clearRecovery = (key) => transaction(true, (rows, store) => {
  const i = rows.findIndex((row) => row.key === key);
  if (i >= 0) rows.splice(i, 1);
  store.delete(key);
});

// Dismissing a prompt only quiets that particular version. A newer write
// gets its own prompt. A dismissed copy remains in File → Project backups.
export const markOffered = (items) => transaction(true, (rows) => {
  const versions = new Set(items.map((row) => row.version));
  for (const row of rows) if (versions.has(row.version)) row.offered = true;
});
