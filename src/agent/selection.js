// Note and clip highlights, rack rows and mixer groups live in the editors.
// Keep these transient selections out of project files and the undo stack.
import { channelOf, fail, noteOut, patternOf } from './helpers.js';
import { clipInfo } from './describe.js';
import { readPage } from './read.js';
import { projectRevision } from './revision.js';

const revisions = new WeakMap();
let sequence = 0;
const ascending = (a, b) => a - b;

function unique(ids, name) {
  if (new Set(ids).size !== ids.length) fail(`${name} contains duplicates.`);
  return ids;
}

function notesAt(list, indices) {
  return unique(indices, 'Note indices').map((index) => list[index] ?? fail(`No note at index ${index}. Read get_pattern with includeIndices.`));
}

function snapshot({ store, editors, rackSelection }, revision, expected) {
  const { channel, pattern, mixer: mixerTrack } = store.project.selected;
  const rackChannels = (rackSelection?.list() ?? (channel == null ? [] : [channel])).sort(ascending);
  const mixerTracks = [...(editors?.mixer.selection ?? [mixerTrack])].sort(ascending);
  const list = store.currentPattern.notes[channel] ?? [];
  const selected = editors?.piano.selection;
  const indices = [];
  if (selected?.size) list.forEach((n, i) => { if (selected.has(n)) indices.push(i); });
  const ids = editors?.playlist.selection;
  const clips = ids?.size ? store.project.playlist.clips.filter((c) => ids.has(c.id)) : [];
  const signature = JSON.stringify([revision, rackChannels, mixerTracks, indices, clips.map((c) => c.id)]);
  const prev = revisions.get(store);
  const selectionRevision = prev?.signature === signature ? prev.selectionRevision : revision + '-' + (++sequence).toString(36);
  revisions.set(store, { signature, selectionRevision });
  if (expected && expected !== selectionRevision) fail('Selection changed. Read get_selection again before continuing.');
  return { channel, pattern, mixerTrack, rackChannels, mixerTracks, selectionRevision, list, indices, clips };
}

export function activeWindow(app) {
  return app.wm?.tiling ? app.tiler?.focus ?? null : app.wm?.active?.id ?? null;
}

export function getSelection(app, a = {}) {
  const page = readPage(app.store, { limit: 128, ...a });
  const { list, indices, clips, ...state } = snapshot(app, page.revision, a.expectedSelection);
  const notes = page.take(indices, ascending).map((index) => ({ index, ...noteOut(list[index]) }));
  const shown = page.take(clips, (x, y) => x.id - y.id).map(clipInfo);
  return {
    ...page.meta(), ...state, activeWindow: activeWindow(app),
    snap: app.ui.snap, scale: app.ui.noteScale?.label ?? null,
    noteCount: indices.length, clipCount: clips.length, notes, clips: shown, clipIds: shown.map((c) => c.id),
  };
}

export function checkRevision(store, expected) {
  if (expected && expected !== projectRevision(store)) fail('Project revision mismatch. Read the project again before continuing.');
}

// Return actual note objects, so identical overlapping notes stay distinct.
export function noteTargets(app, a, pat, channel) {
  checkRevision(app.store, a.expectedRevision);
  const { indices, selection } = a.filter ?? {};
  if (indices && selection) fail('Use either indices or selection.');
  if (indices) return new Set(notesAt(pat.notes[channel] ?? [], indices));
  if (!selection) return null;
  if (app.staging) fail('Use filter.indices and a batch expectedRevision in apply_edits.');
  const state = snapshot(app, projectRevision(app.store), selection);
  if (channel !== state.channel || pat.id !== state.pattern) fail('Selection belongs to a different pattern or channel.');
  if (!state.indices.length) fail('No notes selected in the piano roll.');
  return new Set(state.indices.map((i) => state.list[i]));
}

export function selectedClips(app, selection) {
  if (app.staging) fail('Use clip ids and a batch expectedRevision in apply_edits.');
  const { clips } = snapshot(app, projectRevision(app.store), selection);
  if (!clips.length) fail('No clips selected in the Playlist.');
  return clips;
}

export function setSelection(a, app) {
  const { store, rackSelection, editors } = app;
  checkRevision(store, a.expectedRevision);
  if (a.expectedSelection) snapshot(app, projectRevision(store), a.expectedSelection);

  // Resolve the entire request against the destination pattern and channel
  // before sending any events. These events can clear an editor selection.
  const pat = patternOf(store, a.pattern);
  const rows = a.rackChannels && unique(a.rackChannels.map((r) => channelOf(store, r).id), 'rackChannels');
  const channel = a.channel === undefined ? rows?.[0] ?? store.project.selected.channel : channelOf(store, a.channel).id;
  if (rows && !rows.includes(channel)) fail('rackChannels must include channel.');
  const tracks = a.mixerTracks && unique(a.mixerTracks, 'mixerTracks');
  const mixer = a.mixerTrack ?? tracks?.[0];
  if (tracks && !tracks.includes(mixer)) fail('mixerTracks must include mixerTrack.');
  if (tracks?.length > 1 && tracks.includes(0)) fail('Choose the master by itself or a group of inserts.');
  const notes = a.noteIndices && notesAt(pat.notes[channel] ?? [], a.noteIndices);
  if (a.clipIds) {
    const live = new Set(store.project.playlist.clips.map((c) => c.id));
    for (const id of unique(a.clipIds, 'clipIds')) if (!live.has(id)) fail(`No playlist clip with id ${id}`);
  }
  if ((rows && !rackSelection) || (tracks && !editors?.mixer) || (notes && !editors?.piano) ||
      (a.clipIds && !editors?.playlist) || (a.focus && !editors?.[a.focus])) fail('Selection needs the live editor.');

  if (a.pattern !== undefined) store.selectPattern(pat.id);
  if ((rows || a.channel !== undefined) && rackSelection) rackSelection.select(rows ?? [channel], channel);
  else if (a.channel !== undefined) store.selectChannel(channel);
  if (mixer !== undefined && editors?.mixer) editors.mixer.select(tracks ?? [mixer], mixer);
  else if (mixer !== undefined) {
    store.project.selected.mixer = mixer;
    store.emit('mixerSelection');
  }
  if (notes) editors.piano.select(notes);
  if (a.clipIds) editors.playlist.select(a.clipIds);
  if (a.focus) editors[a.focus].revealSelection();
  return getSelection(app);
}
