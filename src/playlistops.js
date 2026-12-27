// Playlist operations shared by the playlist window and agent tools: time markers and splitting a pattern clip into
// one clip per channel. Each mutates the project; the caller checkpoints first and emits afterwards.

import { clipMuted, playlistSolo, MAX_STEP } from './timeline.js';
import { pruneTakes, remapTakes } from './takegroups.js';
import { automationName } from './automation.js';

/** Fork each selected pattern or automation, preserving placement, trims,
 * clip groups and the linked control. The next edit only affects its copy. */
export function uniqueSources(store, clips) {
  const p = store.project;
  const kinds = {};
  const live = new Set(p.playlist.clips);
  const copies = new Map(), sizes = new Map();
  const result = [];
  let events = 0;
  for (const clip of new Set(clips)) {
    if (!live.has(clip)) throw new RangeError('This clip is no longer in the project.');
    const auto = clip.type === 'auto';
    if (!auto && (clip.type || 'pattern') !== 'pattern') continue;
    const prop = auto ? 'autoId' : 'pat', list = auto ? 'automations' : 'patterns';
    const nameOf = (s) => auto ? automationName(store, s) : s.name;
    const group = kinds[list] ??= {
      byId: new Map(p[list].map((s) => [s.id, s])), names: new Set(p[list].map(nameOf)), next: new Map(),
    };
    const source = group.byId.get(clip[prop]);
    if (!source) throw new RangeError('This clip has no source.');
    if (!sizes.has(source)) sizes.set(source, auto ? source.points.length : Object.values(source.notes).reduce((n, xs) => n + xs.length, 0));
    events += sizes.get(source);
    if (events > 1e6) throw new RangeError('This would copy over a million events. Select fewer clips.');
    const base = nameOf(source).replace(/ #\d+$/, '');
    let n = group.next.get(base) ?? 2;
    while (group.names.has(`${base} #${n}`)) n++;
    const name = `${base} #${n}`;
    group.names.add(name);
    group.next.set(base, n + 1);
    if (!copies.has(source)) copies.set(source, []);
    const copy = { ...structuredClone(source), id: store.uid(), name };
    delete copy.followTarget;
    copies.get(source).push(copy);
    clip[prop] = copy.id;
    if (!auto) p.selected.pattern = copy.id;
    result.push({ clip: clip.id, [auto ? 'automation' : 'pattern']: copy.id, name });
  }
  for (const key of Object.keys(kinds)) p[key] = p[key].flatMap((s) => copies.has(s) ? [s, ...copies.get(s)] : s);
  return result;
}

/** Time markers, sorted: [{ id, step, name }]. */
export function markers(store) {
  const list = store.project.markers ?? [];
  return [...list].sort((a, b) => a.step - b.step);
}

export function addMarker(store, step, name) {
  const p = store.project;
  p.markers ??= [];
  const m = { id: store.uid(), step: Math.max(0, Math.round(step * 1000) / 1000), name: name || `Marker ${p.markers.length + 1}` };
  p.markers.push(m);
  return m;
}

export function removeMarker(store, id) {
  const p = store.project;
  const before = p.markers?.length ?? 0;
  p.markers = (p.markers ?? []).filter((m) => m.id !== id);
  return p.markers.length < before;
}

/** The marker after / before a position (for jumping), or null. */
export function nextMarker(store, step, dir = 1) {
  const list = markers(store);
  if (dir > 0) return list.find((m) => m.step > step + 1e-6) ?? null;
  return [...list].reverse().find((m) => m.step < step - 1e-6) ?? null;
}

/** Coincident markers label one position and must never make a zero-length loop. */
export function markerRegions(store, list = markers(store)) {
  const bar = store.barSteps;
  const songEnd = Math.ceil(store.playlistEndStep() / bar) * bar;
  const regions = [];
  let next;
  for (let i = list.length - 1; i >= 0; i--) {
    const marker = list[i];
    const start = marker.step;
    if (list[i + 1]?.step > start) next = list[i + 1];
    const end = Math.min(MAX_STEP, next?.step ?? Math.max(start + bar, songEnd));
    regions.push({ marker, next, loop: end > start ? { start, end } : null });
  }
  return regions.reverse();
}

/**
 * Split a pattern clip into one clip per channel that plays in that pattern (FL's "Split by channel"): each channel's
 * notes go into a new pattern named after it, placed on the clip's track and the free tracks below. The original
 * pattern is kept. Returns the new clips (empty when the pattern has fewer than two channels with notes).
 */
export function splitByChannel(store, clip) {
  const pat = store.pattern(clip.pat);
  if (!pat || clip.type !== 'pattern' || !store.project.playlist.clips.includes(clip)) return [];
  const chans = store.project.channels.filter((ch) => pat.notes[ch.id]?.length);
  if (chans.length < 2) return [];
  const clips = store.project.playlist.clips;
  // Keep the first part where it is. Prefer lanes below it, wrapping at the bottom.
  const { mute, solo } = store.project.playlist.tracks[clip.track];
  const free = store.freePlaylistTracks(clip.start, clip.len, { muted: !!mute, solo: !!solo });
  const lanes = [clip.track, ...free.filter((t) => t > clip.track), ...free.filter((t) => t < clip.track)];
  if (lanes.length < chans.length) throw new Error('Not enough free playlist tracks to split this pattern.');
  const bars = store.patternSteps(pat) / store.barSteps;
  clips.splice(clips.indexOf(clip), 1);
  const made = [];
  for (const ch of chans) {
    const np = store._addPattern(`${pat.name} - ${ch.name}`);
    np.color = ch.color;
    np.bars = bars;
    np.notes[ch.id] = pat.notes[ch.id].map((n) => ({ ...n }));
    const track = lanes[made.length];
    if (solo) store.project.playlist.tracks[track].solo = true;
    made.push(store.addClip({ ...clip, pat: np.id, track }));
  }
  return made;
}

export function renderableClips(project, ids) {
  const selected = new Set(ids);
  const solo = playlistSolo(project);
  return project.playlist.clips.filter((c) => selected.has(c.id) && c.type !== 'auto' && !clipMuted(project, c, solo));
}

// ---------- clip groups ----------
// Like FL Studio's grouped clips: an optional `group` field on playlist clips, and clips that share one select and
// move together. The field is plain project data, so it rides along through save/load, undo/redo and every
// `{ ...clip }` copy; copies that should stand on their own get fresh groups (remapGroups) instead.

/** A fresh group id. Kept a string so it can never collide with the numeric clip/pattern ids. */
export function newGroupId(store) {
  return `g${store.uid()}`;
}

/** Every clip in `clip`'s group, or just `clip` when it is ungrouped (or its group mates are all gone). */
export function groupOf(store, clip) {
  if (clip.group == null) return [clip];
  const members = store.project.playlist.clips.filter((c) => c.group === clip.group);
  return members.includes(clip) ? members : [clip];
}

/** Put all of `list` into one new group ("Group selected"). Returns the group id, or null with fewer than two project clips. */
export function groupClips(store, list) {
  const selected = new Set(list);
  const members = store.project.playlist.clips.filter((c) => selected.has(c));
  if (members.length < 2) return null;
  const id = newGroupId(store);
  for (const c of members) c.group = id;
  return id;
}

/** Take every clip in `list` out of its group ("Ungroup selected"). Returns how many were grouped. */
export function ungroupClips(store, list) {
  let n = 0;
  for (const c of list) if (c.group != null) { delete c.group; n++; }
  return n;
}

/** Drop group fields that no longer group anything: deletions can leave a group with a single clip. */
export function pruneGroups(store) {
  pruneTakes(store.project.playlist.clips);
  const counts = new Map();
  for (const c of store.project.playlist.clips) if (c.group != null) counts.set(c.group, (counts.get(c.group) ?? 0) + 1);
  for (const c of store.project.playlist.clips) if (c.group != null && counts.get(c.group) < 2) delete c.group;
}

/**
 * Give pasted or duplicated clips their own groups: each group among `clips` becomes a fresh group with the same
 * members, so a copied set stays grouped together but no longer moves with the originals. Mutates `clips` in place.
 */
export function remapGroups(clips, store) {
  remapTakes(store, clips);
  const fresh = new Map();
  for (const c of clips) {
    if (c.group == null) continue;
    if (!fresh.has(c.group)) fresh.set(c.group, newGroupId(store));
    c.group = fresh.get(c.group);
  }
  return clips;
}
