import { Emitter } from './util.js';

export const fileName = (path) => path.split(/[\\/]/).filter(Boolean).pop() || path;
const mb = 1024 * 1024;

// Bound RAM by actual audio size. One long recording alone can be larger
// than a whole drum pack. Also coalesce reads for double click and drop.
function audioCache(limit, load, size) {
  let total = 0;
  const saved = new Map(), pending = new Map();
  function get(key) {
    const value = saved.get(key);
    if (value) { saved.delete(key); saved.set(key, value); }
    return value;
  }
  async function read(key) {
    const value = get(key);
    if (value) return value;
    if (pending.has(key)) return pending.get(key);
    const job = load(key);
    pending.set(key, job);
    try {
      const result = await job;
      if (pending.get(key) !== job) throw new Error('Sample folders changed during loading. Try again.');
      const bytes = size(result);
      if (bytes <= limit) {
        total += bytes;
        saved.set(key, result);
        while (total > limit || saved.size > 128) {
          const oldest = saved.keys().next().value;
          total -= size(saved.get(oldest));
          saved.delete(oldest);
        }
      }
      return result;
    } finally {
      if (pending.get(key) === job) pending.delete(key);
    }
  }
  return { read, get, clear() { saved.clear(); pending.clear(); total = 0; } };
}

const abort = () => new DOMException('Sample folders changed', 'AbortError');

/** Folder access goes through the native picker grants. Browser and MCP
 * search the same in-memory directory snapshot. No audio is read by a scan. */
export class SampleLibrary extends Emitter {
  constructor(api, engine) {
    super();
    this.api = api;
    this.folders = [];
    this.dirs = new Map();
    this.loads = new Map();
    this.revision = 0;
    this.data = audioCache(32 * mb, (file) => api.read(file), (data) => data.byteLength);
    this.decoded = audioCache(64 * mb, async (file) => engine.decodeSample(await this.data.read(file)),
      (buf) => buf.length * buf.numberOfChannels * 4);
    this.ready = this.change('folders').catch((error) => {
      this.error = error;
      this.emit('error', error);
    });
  }

  async change(method, path) {
    const ticket = this.ticket = {};
    const folders = await this.api[method](path);
    if (this.ticket !== ticket) return;
    this.error = null;
    this.folders = [...new Set(folders)];
    this.refresh();
  }

  refresh() {
    this.revision++;
    this.dirs.clear();
    this.loads.clear();
    this.data.clear();
    this.decoded.clear();
    this.index = null;
    this.emit('refresh');
  }

  audioFile(path) {
    const { revision, decoded } = this;
    return {
      name: fileName(path),
      arrayBuffer: () => {
        if (revision !== this.revision) throw abort();
        return this.data.read(path);
      },
      get buffer() { return decoded.get(path); },
    };
  }

  /** Stale reads cannot repopulate a refreshed or removed directory. */
  async list(dir) {
    if (this.dirs.has(dir)) return this.dirs.get(dir);
    if (this.loads.has(dir)) return this.loads.get(dir);
    const revision = this.revision;
    const task = this.api.list(dir).catch((e) => e instanceof Error ? e : new Error(String(e))).then((entries) => {
      if (this.revision !== revision) throw abort();
      this.loads.delete(dir);
      this.dirs.set(dir, entries);
      return entries;
    });
    this.loads.set(dir, task);
    return task;
  }

  /** Read at most four directories at once. Reuse completed folder reads on
   * cancellation and preserve the native sort order across concurrent reads. */
  async scan({ signal, progress } = {}) {
    await this.ready;
    if (this.error) throw this.error;
    signal?.throwIfAborted();
    if (this.index) return this.index;
    const revision = this.revision;
    const queued = new Set(this.folders);
    const dirs = this.folders.map((path) => ({ path, parent: fileName(path), root: path }));
    const files = [], errors = [], seen = new Set();
    let at = 0, last = performance.now();
    while (at < dirs.length) {
      const batch = dirs.slice(at, at + 4);
      const results = await Promise.all(batch.map((d) => this.list(d.path)));
      if (this.revision !== revision) throw abort();
      signal?.throwIfAborted();
      for (const entries of results) {
        const { path, parent, root } = dirs[at++];
        if (entries instanceof Error) { errors.push(path); continue; }
        for (const entry of entries) {
          if (entry.dir) {
            if (queued.has(entry.path)) continue;
            queued.add(entry.path);
            dirs.push({ path: entry.path, parent: parent + ' / ' + entry.name, root });
          } else if (!seen.has(entry.path)) {
            seen.add(entry.path);
            files.push({ path: entry.path, name: entry.name, parent, root });
          }
        }
      }
      if (performance.now() - last > 90) {
        progress?.(files, at);
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (this.revision !== revision) throw abort();
        signal?.throwIfAborted();
        last = performance.now();
      }
    }
    return this.index ??= { files, errors, revision };
  }
}
