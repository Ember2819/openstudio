import { detectTempo, tempoRegion } from '../../audio/tempodetect.js';
import { bool, choice, int, num, obj, ref, str } from '../schema.js';
import { channelOf, fail } from '../helpers.js';
import { soundQuery } from '../../soundquery.js';
import { PAGE, readPage } from '../read.js';
import { projectRevision } from '../revision.js';
import { CHANNEL_MODES } from '../../audio/sampleedit.js';
import { openSampleCopy, SAMPLE_DESTINATIONS } from '../../samplecopy.js';
import { padIndex, padSlot } from './pads.js';

function destination(store, args) {
  const kind = args.destination ?? 'library';
  const target = { kind };
  if (kind === 'sampler' || kind === 'layer') {
    if (args.channel == null) fail('Specify the destination channel.');
    target.channel = channelOf(store, args.channel).id;
  } else if (args.channel != null) fail('Only sampler and layer take a channel.');
  if (kind === 'layer') {
    if (args.pad == null || args.layer == null) fail('Specify the destination pad and layer number.');
    target.index = padIndex(args.pad);
    target.layer = args.layer - 1;
  } else if (args.pad != null || args.layer != null) fail('Only a layer destination takes pad and layer numbers.');
  if (kind === 'clip') {
    if (args.clip == null) fail('Specify the audio clip id.');
    target.clip = args.clip;
  } else if (args.clip != null) fail('Only a clip destination takes a clip id.');
  return target;
}

export const tools = [{
  name: 'detect_tempo',
  title: 'Detect sample tempo',
  description: 'Measure a repeating pulse in the first 90 seconds of a project sample or trimmed audio clip. Provide exactly one ID. Returns bpm (null when uncertain), alternatives and relative strengths. Check half and double time. To fit a clip, pass the chosen source bpm with stretch and preserveSource to update_clips.',
  inputSchema: obj({
    sample: int('Project sample ID from get_project'),
    clip: int('Playlist audio clip ID from get_playlist'),
    near: num('Prefer this BPM when candidates are close. Defaults to project tempo.', { minimum: 10, maximum: 522 }),
    expectedRevision: PAGE.expectedRevision,
  }),
  annotations: { readOnlyHint: true, openWorldHint: false, title: 'Detect sample tempo' },
  async run(a, { store, engine, transport, signal }) {
    if ((a.clip == null) === (a.sample == null)) fail('Pass either clip or sample.');
    const revision = projectRevision(store);
    if (a.expectedRevision != null && a.expectedRevision !== revision) fail('Project revision mismatch. Read the project again.');
    const clip = a.clip == null ? null : store.project.playlist.clips.find((c) => c.type === 'audio' && c.id === a.clip);
    if (a.clip != null && !clip) fail('Choose an audio clip from get_playlist.');
    const id = clip ? clip.sampleId : a.sample;
    const sample = store.samples.get(id) ?? fail('Choose a project sample from get_project.');
    const buffer = sample.buffer ?? await engine.ensureSample(id);
    signal?.throwIfAborted();
    if (!buffer) fail('Could not decode the sample.');
    if (revision !== projectRevision(store)) fail('The project changed while decoding the sample.');
    const region = clip ? tempoRegion(clip, transport.songTempo, buffer) : { seconds: buffer.duration };
    const result = await detectTempo(buffer, { ...region, near: a.near ?? store.project.bpm, signal });
    if (revision !== projectRevision(store)) fail('The project changed during tempo detection.');
    return { revision, sample: id, clip: clip?.id, seconds: region.seconds, ...result,
      bars: result.bpm ? region.seconds * result.bpm / (15 * store.barSteps) : null };
  },
}, {
  name: 'search_samples',
  title: 'Search samples',
  description: 'Search project samples and folders added to the Browser, including subfolders. Project results have IDs ready to use. Folder results have paths for import_sample. Search never reads audio. Space-separated words all match across names and folders. Supports quoted phrases, *, OR and NOT. Default 50 results. Follow page.nextOffset with expectedRevision and expectedFolderRevision.',
  inputSchema: obj({
    query: str('Name or folder terms. Empty lists all samples.', { maxLength: 512 }),
    scope: choice(['all', 'project', 'folders'], 'Where to search. Default all.'),
    offset: PAGE.offset,
    limit: int('Page size, default 50', { minimum: 1, maximum: 250 }),
    expectedRevision: PAGE.expectedRevision,
    expectedFolderRevision: int('Require the folderRevision of a previous search', { minimum: 0 }),
    refresh: bool('Refresh folder listings before the first page. Default false.'),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false, title: 'Search samples' },
  async run(args, app) {
    const { store, signal } = app;
    const { scope = 'all', query = '', refresh } = args;
    const library = scope !== 'project' && app.browser?.library;
    if (scope === 'folders' && !library) fail('The desktop sample library is unavailable.');
    if (refresh && (!library || args.offset || args.expectedFolderRevision != null)) fail('Refresh folders only at the start of a new search.');
    const page = readPage(store, { limit: 50, ...args });
    const revision = page.meta().revision;
    if (library) {
      await library.ready;
      signal?.throwIfAborted();
      if (refresh) library.refresh();
    }
    const folderRevision = library?.revision ?? 0;
    if (args.expectedFolderRevision != null && args.expectedFolderRevision !== folderRevision) fail('Sample folder revision mismatch. Restart the search.');
    const index = library && await library.scan({ signal });
    const filter = soundQuery(query);
    const hits = [];
    if (scope !== 'folders') {
      for (const [id, sample] of store.samples) {
        if (!filter.match(sample.name)) continue;
        const { name, data, buffer } = sample;
        hits.push({ id, name, bytes: data.byteLength, ...(buffer && { channels: buffer.numberOfChannels, frames: buffer.length, sampleRate: buffer.sampleRate }) });
      }
    }
    if (index) {
      for (let i = 0; i < index.files.length; i++) {
        if (i && i % 4096 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          signal?.throwIfAborted();
        }
        const file = index.files[i];
        if (filter.match(file.parent + ' / ' + file.name)) hits.push(file);
      }
      if (library.revision !== folderRevision) fail('Sample folders changed. Restart the search.');
    }
    if (projectRevision(store) !== revision) fail('The project changed during search. Restart the search.');
    const { first, end } = page.sortedRange(0, hits.length);
    const samples = hits.slice(first, end).map((hit) => hit.path
      ? { source: 'folder', name: hit.name, path: hit.path }
      : { source: 'project', ...hit });
    return {
      ...page.meta(), folderRevision, samples,
      ...(index && { folders: library.folders.length, unreadableFolders: index.errors.length }),
    };
  },
}, {
  name: 'edit_sample',
  title: 'Edit a copy of a sample',
  description: 'Make a 32-bit float WAV copy of a project sample. Select decoded source frames [start, end), then optionally trim silence, process channels, reverse, remove DC, fade, normalize, adjust gain and invert. The original stays in the project. Default destination is the sample library. With a sampler, layer or clip destination, only that reference changes. Use dryRun to measure audio, then expectedRevision to apply as one undoable edit.',
  inputSchema: obj({
    sample: int('Sample id in get_project or import_sample'),
    name: str('Copy name without a path', { minLength: 1, maxLength: 160, pattern: '^[^/\\\\]+$' }),
    destination: choice(SAMPLE_DESTINATIONS, 'library, newSampler, existing single-sample sampler, drum layer or audio clip'),
    channel: ref('Destination sampler or drum kit'),
    pad: padSlot,
    layer: int('One-based layer number', { minimum: 1, maximum: 32 }),
    clip: int('Destination audio clip id'),
    start: int('First decoded frame (inclusive), default 0', { minimum: 0 }),
    end: int('First excluded frame, default source length', { minimum: 1 }),
    trimDb: num('Trim quiet edges below this amplitude in dBFS', { minimum: -120, maximum: 0 }),
    fadeIn: int('Fade in over this many output frames', { minimum: 0 }),
    fadeOut: int('Fade out over this many output frames', { minimum: 0 }),
    channels: choice(CHANNEL_MODES, 'Stereo channel processing. Mono averages L and R. Side is (L - R) / 2'),
    reverse: bool('Reverse the selected audio'),
    invert: bool('Invert polarity'),
    removeDc: bool('Subtract each selected channel’s average'),
    normalizeDb: num('Normalize peak level in dBFS, linking channels', { minimum: -96, maximum: 0 }),
    gainDb: num('Gain after normalization, in dB', { minimum: -96, maximum: 24 }),
    dryRun: bool('Measure the result without adding a sample'),
    expectedRevision: str('Require this project revision', { minLength: 1, maxLength: 128 }),
  }, ['sample']),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  async run(args, app) {
    const { store } = app;
    const revision = projectRevision(store);
    if (args.expectedRevision && args.expectedRevision !== revision) fail('Project revision mismatch. Preview the edit again.');
    const target = destination(store, args);
    const copy = await openSampleCopy(app, args.sample, target);
    const result = await copy.render(args);
    const { buffer } = copy;
    const source = { sample: args.sample, sampleRate: buffer.sampleRate, frames: buffer.length, channels: buffer.numberOfChannels };
    const info = { source, ...result.info, clipping: result.info.peak > 1, destination: target.kind };
    if (args.dryRun) {
      copy.verify();
      if (revision !== projectRevision(store)) fail('The project changed during preview. Preview the edit again.');
      return { ...info, revision, dryRun: true };
    }
    const saved = await copy.publish(result, target, args.name);
    return { ...info, ...saved, revision: projectRevision(store) };
  },
}];
