import { arr, bool, choice, int, maybe, num, step, obj, str } from '../schema.js';
import { edit, fail, guardRecording } from '../helpers.js';
import { summarize, transportInfo } from '../describe.js';
import { importMidiClip, parseMidi } from '../../midiimport.js';
import { buildMidi } from '../../midifile.js';
import { importFlp, flpSamplePaths } from '../../flp.js';
import { arrangementList, readFlpSource } from '../../flpsource.js';
import { isAudioFile } from '../../samples.js';
import { FlpLinks } from '../../flprelink.js';
import { saveSnapshot, watchProject } from '../../projectio.js';
import { PLAYLIST_TRACKS, validTimeSig } from '../../state.js';

const RO = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/** Refuse to throw away the user's unsaved work unless the agent says so explicitly. */
function guardUnsaved(app, force, what) {
  guardRecording(app);
  if (app.store.dirty && !force) fail(`The project has unsaved changes. Save it first (save_project), or pass force: true to ${what} anyway and discard them.`);
}

const setTitle = (app) => !app.staging && globalThis.window?.studioAPI?.setTitle(`${app.store.dirty ? '*' : ''}${app.store.project.name} — OpenStudio`);

function checkOpen(app, unchanged) {
  app.signal?.throwIfAborted();
  guardRecording(app);
  if (!unchanged()) fail('The project changed while opening the file. Review the current project and try again.');
}

const ARCHIVE_ENTRY = str('Project path inside the ZIP. Use the exact value from inspect_flp.', { minLength: 1 });

async function flpSource(app, { path, archiveEntry }, inspect = false) {
  try {
    const data = await app.files.read(path);
    return await readFlpSource(data, path, { entry: archiveEntry, inspect, signal: app.signal });
  } catch (err) { fail(`Could not open ${path}: ${err.message}`); }
}

async function adjacentFiles(app, path, flp, explicit) {
  const dir = path.replace(/[\\/][^\\/]*$/, '');
  const samples = new Map(), resolved = new Map();
  for (const ref of flpSamplePaths(flp)) {
    if (explicit.has(ref)) continue;
    const base = ref.split(/[\\/]/).pop();
    if (!isAudioFile({ name: base })) continue;
    for (const candidate of [ref, `${dir}/${base}`, `${dir}/Samples/${base}`]) {
      app.signal?.throwIfAborted();
      if (candidate.includes('%')) continue;
      if (!resolved.has(candidate)) {
        try { resolved.set(candidate, await app.files.read(candidate)); }
        catch { resolved.set(candidate, null); }
      }
      const data = resolved.get(candidate);
      if (data) { samples.set(ref, { name: base, data }); break; }
    }
  }
  return samples;
}

async function relink(app, flp, samples, choices) {
  const links = new FlpLinks(flp, samples);
  const files = new Map();
  try {
    for (const { reference, path } of choices) {
      if (links.chosen.has(reference)) fail(`Duplicate replacement for “${reference}”.`);
      if (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) || !isAudioFile({ name: path })) {
        fail('Each replacement needs an absolute path to an audio file.');
      }
      if (!files.has(path)) {
        const name = path.split(/[\\/]/).pop();
        files.set(path, { filename: path, audio: () => ({ name, arrayBuffer: () => app.files.read(path) }) });
      }
      links.choose(reference, files.get(path));
    }
    const ready = await links.ready(app.engine, app.signal);
    for (const [ref, sample] of ready) samples.set(ref, sample);
    return ready.size;
  } catch (err) { fail(`Could not link samples. ${err.message}`); }
}

async function openFlp(app, args, unchanged) {
  const source = await flpSource(app, args);
  const { flp, entry, ambiguous, name } = source;
  const choices = args.sampleFiles ?? [];
  const explicit = new Set(choices.map((c) => c.reference));
  const samples = source.samples ?? await adjacentFiles(app, args.path, flp, explicit);
  checkOpen(app, unchanged);
  const relinked = choices.length ? await relink(app, flp, samples, choices) : 0;
  checkOpen(app, unchanged);
  app.transport.stop();
  let report;
  try { report = importFlp(app.store, flp, { name, samples, arrangement: args.arrangement }); }
  catch (err) { fail(`Could not import ${args.path}: ${err.message}`); }
  app.store.filePath = null;
  app.store.finishLoad();
  app.store.dirty = true;
  app.autosave?.discard();
  setTitle(app);
  return { ...summarize(app), imported: { flVersion: flp.version, archiveEntry: entry, relinked, ambiguous: ambiguous?.filter((ref) => !samples.has(ref)), ...report } };
}

export const tools = [
  {
    name: 'get_project',
    title: 'Get project',
    description: 'Overview of the open project: tempo, mode, loop, channels (with their settings), patterns, playlist summary, the mixer tracks in use, automations, samples, transport state and unsaved-changes flag. Includes a revision token for apply_edits and paged reads. Request detail index for ids or summary for counts. Call this first. Use get_pattern for notes, get_playlist for clips.',
    inputSchema: obj({ detail: choice(['summary', 'index', 'full'], 'summary for counts and transport, index for ids and names, full for all settings (default)') }),
    annotations: { ...RO, title: 'Get project' },
    run: (a, app) => summarize(app, a.detail),
  },
  {
    name: 'set_project',
    title: 'Project settings',
    description: 'Change project-level settings: name, tempo, swing, master pitch, pattern/song mode, the loop region (start/end in steps, or null to clear), loop playback and the metronome. Only the fields you pass change.',
    inputSchema: obj({
      name: str('Project name'),
      bpm: num('Tempo in beats per minute', { minimum: 10, maximum: 522 }),
      timeSig: arr(int('', { minimum: 1, maximum: 32 }), 'Time signature [beats per bar, beat unit (2, 4, 8 or 16)], e.g. [3, 4] or [6, 8]. A bar is beats × 16 / unit steps. compose and build_song scale their templates to the project meter.', { minItems: 2, maxItems: 2 }),
      swing: num('Swing amount 0-1 (shifts every second step)', { minimum: 0, maximum: 1 }),
      masterPitch: int('Master transposition in semitones', { minimum: -12, maximum: 12 }),
      mode: choice(['pattern', 'song'], '"pattern" loops the selected pattern, "song" plays the playlist'),
      loop: maybe(obj({ start: step('Loop start in steps'), end: step('Loop end in steps') }, ['start', 'end'])),
      loopEnabled: bool('Whether playback honours the loop region (song mode)'),
      metronome: bool('Metronome click during playback'),
      autoCrossfades: bool('Automatically crossfade pairs of overlapping recordings on the same track unless there are manual fades. Default off.'),
    }),
    annotations: { ...WRITE, idempotentHint: true, title: 'Project settings' },
    run(a, app) {
      const { store, transport } = app;
      const p = store.project;
      if (a.loop && !(a.loop.end > a.loop.start)) fail('loop.end must be greater than loop.start');
      if (a.timeSig && !validTimeSig(a.timeSig)) fail('timeSig must be [1-32, 2|4|8|16]');
      edit(store, () => {
        if (a.name !== undefined) { p.name = a.name.trim() || p.name; store.emit('patterns'); setTitle(app); }
        if (a.bpm !== undefined) transport.setBpm(a.bpm);
        if (a.timeSig !== undefined) {
          const lens = new Map(p.patterns.map((pat) => [pat, store.patternSteps(pat)]));
          p.timeSig = [a.timeSig[0], a.timeSig[1]];
          for (const [pat, len] of lens) pat.bars = Math.max(1, Math.ceil(len / store.barSteps - 1e-6));
          store.emit('patterns');
        }
        if (a.swing !== undefined) p.swing = a.swing;
        if (a.masterPitch !== undefined) p.masterPitch = a.masterPitch;
        if (a.mode !== undefined) transport.setMode(a.mode);
        if (a.autoCrossfades !== undefined) {
          if (a.autoCrossfades) p.playlist.autoCrossfades = true;
          else delete p.playlist.autoCrossfades;
          store.emit('playlist');
        }
        if (a.loop !== undefined) { p.loop = a.loop ? { start: a.loop.start, end: a.loop.end } : null; store.emit('loop'); }
      });
      if (a.loopEnabled !== undefined) transport.setLoop(a.loopEnabled);
      if (a.metronome !== undefined) transport.setMetronome(a.metronome);
      store.emit('settings');
      return { name: p.name, bpm: p.bpm, autoCrossfades: !!p.playlist.autoCrossfades, timeSig: p.timeSig, swing: p.swing, masterPitch: p.masterPitch, mode: p.mode, loop: p.loop, loopEnabled: transport.loopEnabled, metronome: transport.metronome };
    },
  },
  {
    name: 'new_project',
    title: 'New project',
    description: 'Start a new project (a small default drum rack), or the demo song. Refuses while there are unsaved changes unless force is true.',
    inputSchema: obj({ demo: bool('Load the demo song instead of an empty project'), force: bool('Discard unsaved changes') }),
    annotations: { ...WRITE, destructiveHint: true, title: 'New project' },
    run(a, app) {
      guardUnsaved(app, a.force, 'start a new project');
      app.transport.stop();
      if (a.demo) app.actions.loadDemo(); else app.store.resetToDefault();
      app.store.filePath = null;
      app.autosave?.discard();
      setTitle(app);
      return summarize(app);
    },
  },
  {
    name: 'inspect_flp',
    title: 'Inspect FL Studio project',
    description: 'Read an FLP or zipped FL Studio package without changing the project or importing audio. Lists arrangement indices, sample references and matches inside a ZIP. For archives containing multiple projects, first list entries, then pass archiveEntry.',
    inputSchema: obj({ path: str('Absolute path of the .flp or .zip file'), archiveEntry: ARCHIVE_ENTRY }, ['path']),
    annotations: { ...RO, title: 'Inspect FL Studio project' },
    async run(a, app) {
      if (!/\.(flp|zip)$/i.test(a.path)) fail('Choose a .flp or .zip project.');
      const { flp, entries, entry, name, matched, ambiguous, missing } = await flpSource(app, a, true);
      if (!flp) return { entries, chooseArchiveEntry: true };
      return {
        entries, archiveEntry: entry, name: flp.title || name, flVersion: flp.version,
        bpm: flp.bpm, timeSig: flp.timeSig, channels: flp.channels.length, patterns: flp.patterns.length,
        arrangements: arrangementList(flp), samplePaths: flpSamplePaths(flp), matched, ambiguous, missing,
      };
    },
  },
  {
    name: 'open_project',
    title: 'Open project',
    description: 'Open an .osp project or import an FL Studio .flp or .zip package. FL plugins use built-in substitutes. Use inspect_flp to choose an archiveEntry and arrangement. Pass sampleFiles to locate loose samples or supply missing or ambiguous ones in a ZIP. ZIP imports only read external samples when explicitly listed. Unsaved changes require force.',
    inputSchema: obj({
      path: str('Absolute path of the .osp, .flp or .zip file'), force: bool('Discard unsaved changes'),
      archiveEntry: ARCHIVE_ENTRY,
      sampleFiles: arr(obj({
        reference: str('Exact original FLP sample path from inspect_flp', { minLength: 1 }),
        path: str('Absolute path to the replacement audio file', { minLength: 1 }),
      }, ['reference', 'path']), 'One replacement per reference. Packaged matches are kept.', { minItems: 1 }),
      arrangement: int('FL arrangement index from inspect_flp. Defaults to the first populated arrangement.', { minimum: 0 }),
    }, ['path']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Open project' },
    async run(a, app) {
      guardUnsaved(app, a.force, 'open another project');
      const unchanged = watchProject(app.store);
      if (/\.(flp|zip)$/i.test(a.path)) return openFlp(app, a, unchanged);
      if (a.archiveEntry !== undefined || a.arrangement !== undefined || a.sampleFiles !== undefined) fail('Only FL Studio projects have archiveEntry, arrangement or sampleFiles options.');
      const text = new TextDecoder().decode(await app.files.read(a.path));
      checkOpen(app, unchanged);
      app.transport.stop();
      try { app.store.load(text, a.path); } catch (err) { fail(`Could not open ${a.path}: ${err.message}`); }
      app.autosave?.discard();
      setTitle(app);
      return summarize(app);
    },
  },
  {
    name: 'save_project',
    title: 'Save project',
    description: 'Save the project to an .osp file. Without a path it saves over the file it was opened from or last saved to.',
    inputSchema: obj({ path: str('Absolute path ending in .osp (optional when the project already has a file)') }),
    annotations: { ...WRITE, idempotentHint: true, openWorldHint: false, title: 'Save project' },
    async run(a, app) {
      const target = a.path ?? app.store.filePath ?? fail('This project has no file yet — pass a path');
      const file = /\.osp$/i.test(target) ? target : `${target}.osp`;
      const name = file.split(/[\\/]/).pop().replace(/\.osp$/i, '');
      const path = await saveSnapshot(app, (text) => app.files.write(file, text), name);
      return { path };
    },
  },
  {
    name: 'import_midi',
    title: 'Import MIDI',
    description: 'Import a Standard MIDI File as a new pattern with one channel per track/MIDI channel (channel 10 becomes a drum kit), and place it in the playlist. On an empty project the file\'s tempo is used.',
    inputSchema: obj({
      path: str('Absolute path of the .mid file'),
      track: int('Playlist track for the new clip (default: first free track)', { minimum: 0, maximum: PLAYLIST_TRACKS - 1 }),
      start: step('Playlist start in steps (default 0)'),
    }, ['path']),
    annotations: { ...WRITE, title: 'Import MIDI' },
    async run(a, app) {
      const { store } = app;
      const { session } = store;
      let parsed;
      try { parsed = parseMidi(await app.files.read(a.path)); } catch (err) { fail(`Could not read MIDI file: ${err.message}`); }
      app.signal?.throwIfAborted();
      if (session !== store.session) fail('The project changed while importing MIDI.');
      const name = a.path.split(/[\\/]/).pop().replace(/\.(mid|midi|rmi)$/i, '');
      let pat;
      try { pat = importMidiClip(store, parsed, { name, start: a.start, track: a.track }); }
      catch (err) { fail(err.message); }
      for (const evt of ['channels', 'patterns', 'selection', 'notes', 'playlist', 'mixer']) store.emit(evt);
      app.transport.emit('bpm');
      return { pattern: pat.id, name: pat.name, bars: pat.bars, channels: store.project.channels.filter((c) => pat.notes[c.id]?.length).map((c) => c.id) };
    },
  },
  {
    name: 'export_midi',
    title: 'Export MIDI',
    description: 'Write the project (the selected pattern, or the whole playlist in song mode) to a Standard MIDI File.',
    inputSchema: obj({ path: str('Absolute path of the .mid file to write'), scope: choice(['auto', 'pattern', 'song'], 'auto = follow the project mode (default)') }, ['path']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Export MIDI' },
    async run(a, app) {
      const song = (a.scope ?? 'auto') === 'auto' ? app.store.project.mode === 'song' : a.scope === 'song';
      const bytes = buildMidi(app.store, { song });
      return { path: await app.files.write(a.path, bytes), bytes: bytes.byteLength };
    },
  },
  {
    name: 'history',
    title: 'Undo / redo',
    description: 'Undo or redo the last edit(s), exactly like Ctrl+Z / Ctrl+Y. Every mutating tool call is one undo step. Includes edits the user made by hand.',
    inputSchema: obj({ action: choice(['undo', 'redo'], 'Direction'), steps: int('How many steps (default 1)', { minimum: 1, maximum: 100 }) }, ['action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Undo / redo' },
    run(a, app) {
      let done = 0;
      for (let i = 0; i < (a.steps ?? 1); i++) { if (!(a.action === 'undo' ? app.store.undo() : app.store.redo())) break; done++; }
      return { done, canUndo: app.store.undoStack.length > 0, canRedo: app.store.redoStack.length > 0 };
    },
  },
  {
    name: 'transport',
    title: 'Transport',
    description: 'Control playback (it plays through the user\'s speakers) or read the position. "seek" moves the playhead to `step` (steps) or `bar` (1-based). Returns the transport state after the action.',
    inputSchema: obj({
      action: choice(['play', 'pause', 'stop', 'toggle', 'seek', 'status'], 'What to do'),
      step: step('Seek target in steps'),
      bar: step('Seek target as a 1-based bar number (bar 1 = the start)', { minimum: 1 }),
    }, ['action']),
    annotations: { ...WRITE, idempotentHint: false, title: 'Transport' },
    run(a, app) {
      const t = app.transport;
      switch (a.action) {
        case 'play': t.play(); break;
        case 'pause': t.pause(); break;
        case 'stop': t.stop(); break;
        case 'toggle': t.togglePlay(); break;
        case 'seek': {
          if (a.step === undefined && a.bar === undefined) fail('seek needs step or bar');
          t.seek(a.step ?? (a.bar - 1) * app.store.barSteps);
          break;
        }
        default: break;
      }
      return transportInfo(app);
    },
  },
];
