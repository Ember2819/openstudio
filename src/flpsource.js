import { parseFlp, flpSamplePaths } from './flp.js';
import { isAudioFile } from './samples.js';

// The archive and selected audio have to fit alongside the live project
// until the entire conversion succeeds. Never unpack files to disk.
const MIB = 1024 * 1024;
export const MAX_PACKAGE = 1024 * MIB;
const MAX_FLP = 128 * MIB;
const MAX_AUDIO = 512 * MIB;
const MAX_ENTRIES = 10000;
const base = (path) => path.split(/[\\/]/).pop();
const parts = (path) => path.normalize('NFC').toLowerCase().split(/[\\/]+/).filter((s) => s && s !== '.');

function usable(entry) {
  const dirs = parts(entry.filename);
  return !entry.directory && !entry.symlink && dirs.length && !dirs.includes('..') && !dirs.includes('__macosx') &&
    !/^(?:[\\/]|[a-z]:)/i.test(entry.filename) && !dirs.at(-1).startsWith('._');
}

// A project may still contain absolute paths from a different machine. Match
// by trailing directories first. Prefer a file beside the selected FLP on a
// tie, and leave ambiguous references unresolved rather than changing a kit.
export function matchFlpSamples(refs, project, entries) {
  const folders = parts(project).slice(0, -1);
  const byName = new Map();
  for (const entry of entries) {
    const path = parts(entry.filename);
    const name = path.at(-1);
    if (!byName.has(name)) byName.set(name, []);
    let shared = 0;
    while (shared < folders.length && shared < path.length - 1 && folders[shared] === path[shared]) shared++;
    byName.get(name).push({ entry, path, shared });
  }
  const matches = new Map(), ambiguous = [], missing = [];
  for (const ref of refs) {
    const path = parts(ref);
    const candidates = byName.get(path.at(-1)) ?? [];
    let best = null, score = -1, tied = false;
    for (const c of candidates) {
      let n = 1;
      while (n < path.length && n < c.path.length && path.at(-1 - n) === c.path.at(-1 - n)) n++;
      const rank = n * (folders.length + 1) + c.shared;
      if (rank > score) { best = c; score = rank; tied = false; }
      else if (rank === score) tied = true;
    }
    if (tied) ambiguous.push(ref);
    else if (!best) missing.push(ref);
    else matches.set(ref, best.entry);
  }
  return { matches, ambiguous, missing };
}

async function readMember(entry, budget, signal) {
  signal?.throwIfAborted();
  const { filename, uncompressedSize: size } = entry;
  if (entry.encrypted) throw new Error(`“${filename}” is password protected. Save an unencrypted project package.`);
  if (![0, 8].includes(entry.compressionMethod)) throw new Error(`“${filename}” must use ZIP store or deflate compression.`);
  if (!Number.isSafeInteger(size) || size < 0 || size > budget) throw new Error(`“${filename}” exceeds the remaining import size limit.`);
  const out = new Uint8Array(size);
  let offset = 0;
  try {
    await entry.getData(new WritableStream({
      write(chunk) {
        if (offset + chunk.length > size) throw new Error('Expanded data exceeds the declared size.');
        out.set(chunk, offset);
        offset += chunk.length;
      },
    }), { signal });
    if (offset !== size) throw new Error('Incomplete data.');
  } catch (err) {
    signal?.throwIfAborted();
    throw new Error(`Could not read “${filename}” from the ZIP. ${err.message}`, { cause: err });
  }
  return out.buffer;
}

export function arrangementList(flp) {
  return flp.arrangements.map((a, index) => ({
    index, name: a.name, clips: a.items.length, tracks: new Set(a.items.map((c) => c.track)).size, markers: a.markers.length,
  }));
}

/** Parse one project, optionally from a ZIP. Inspection only inflates the
 * FLP. Import reads just the referenced audio, once per matching member. */
export async function readFlpSource(data, path, { entry, chooseEntry, inspect = false, signal, progress } = {}) {
  signal?.throwIfAborted();
  if (!/\.zip$/i.test(path)) {
    if (entry !== undefined) throw new Error('archiveEntry is only available for a zipped FL Studio project.');
    return { flp: parseFlp(data), name: base(path).replace(/\.flp$/i, '') };
  }
  if ((data.size ?? data.byteLength) > MAX_PACKAGE) throw new Error('The ZIP is larger than 1 GiB. Open the uncompressed FLP instead.');
  // Node resolves the installed module. The app ships that same module
  // with its license in the staged frontend, independent of node_modules.
  const { ZipReader, Uint8ArrayReader, BlobReader } = await (import.meta.url.startsWith('file:')
    ? import('@zip.js/zip.js/index-native.min.js') : import('../vendor/zip.js/index-native.min.js'));
  const input = data instanceof Blob ? new BlobReader(data) : new Uint8ArrayReader(data instanceof Uint8Array ? data : new Uint8Array(data));
  const zip = new ZipReader(input, { signal, useWebWorkers: false, checkCrc32: true, checkOverlappingEntry: true });
  try {
    let count = 0;
    const projects = [], audio = [];
    for await (const member of zip.getEntriesGenerator()) {
      if (++count > MAX_ENTRIES) throw new Error('This ZIP has over 10,000 entries. Open the uncompressed FLP instead.');
      if (!usable(member)) continue;
      if (/\.flp$/i.test(member.filename)) projects.push(member);
      else if (isAudioFile({ name: member.filename })) audio.push(member);
    }
    if (!projects.length) throw new Error('This ZIP contains no FL Studio project (.flp).');
    const entries = projects.map((p) => p.filename);
    if (entry === undefined && entries.length > 1) {
      if (inspect) return { entries };
      if (!chooseEntry) throw new Error('More than one project in this ZIP. Call inspect_flp and specify archiveEntry.');
      entry = await chooseEntry(entries);
      if (entry == null) return null;
    }
    const file = entry ?? entries[0];
    const candidates = projects.filter((p) => p.filename === file);
    if (candidates.length !== 1) throw new Error(`Expected one project named “${file}” in the ZIP. Found ${candidates.length}.`);
    progress?.(0, file);
    const flp = parseFlp(await readMember(candidates[0], MAX_FLP, signal));
    const refs = flpSamplePaths(flp);
    const { matches, ambiguous, missing } = matchFlpSamples(refs, file, audio);
    const summary = { entries, entry: file, name: base(file).replace(/\.flp$/i, ''), flp, ambiguous, missing, matched: matches.size };
    if (inspect) return summary;
    const unique = new Set(matches.values());
    let budget = MAX_AUDIO;
    for (const member of unique) {
      budget -= member.uncompressedSize;
      if (budget < 0) throw new Error('The referenced audio exceeds 512 MiB. Open the uncompressed FLP instead.');
    }
    const files = new Map();
    budget = MAX_AUDIO;
    for (const member of unique) {
      progress?.(files.size / unique.size, member.filename);
      const bytes = await readMember(member, budget, signal);
      budget -= bytes.byteLength;
      files.set(member, { name: base(member.filename), data: bytes });
    }
    const samples = new Map();
    for (const [ref, member] of matches) samples.set(ref, files.get(member));
    return { ...summary, samples };
  } finally {
    await zip.close();
  }
}
