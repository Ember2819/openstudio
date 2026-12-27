import { MAX_EDIT_NOTES } from './notetools.js';

function rackOrder(store, ids) {
  const wanted = new Set(ids);
  const list = store.project.channels.filter((ch) => wanted.has(ch.id));
  if (!list.length || ids.length !== wanted.size || list.length !== wanted.size) {
    throw new RangeError('Choose distinct channels in the current rack.');
  }
  return list;
}

/** Validate the whole group first. Never allocate some inserts and leave
 * the remaining channels behind. Existing insert settings take priority. */
export function routeChannels(store, ids, mode, track, select = false) {
  const list = rackOrder(store, ids);
  const { mixer } = store.project;
  if (!['free', 'together', 'consecutive'].includes(mode)) throw new RangeError('Choose how to route the channels.');
  if (mode === 'free') {
    if (track != null) throw new RangeError('Leave track unset to find free inserts.');
  } else if (!Number.isInteger(track) || !mixer[track]) throw new RangeError('Choose a mixer track.');
  if (mode === 'consecutive' && list.length >= mixer.length) throw new RangeError('Select at most ' + (mixer.length - 1) + ' channels.');
  if (mode === 'consecutive' && (track === 0 || track + list.length > mixer.length)) {
    throw new RangeError('Choose a starting insert between 1 and ' + (mixer.length - list.length) + '.');
  }

  const used = mode === 'together' ? null : store.usedMixerTracks();
  let next = 1;
  const routes = list.map((ch, i) => {
    let dest = track;
    if (mode === 'free') {
      while (used.has(next)) next++;
      if (next >= mixer.length) throw new RangeError('Not enough free mixer inserts for the selection.');
      dest = next++;
    } else if (mode === 'consecutive') dest += i;
    return { channel: ch.id, from: ch.mixer, mixer: dest };
  });
  const changed = routes.some((r) => r.from !== r.mixer);
  if (changed) {
    store.transaction(() => {
      routes.forEach((route, i) => {
        const ch = list[i];
        ch.mixer = route.mixer;
        if (used && !used.has(ch.mixer)) mixer[ch.mixer].name = ch.name;
      });
      if (select) store.project.selected.mixer = routes[0].mixer;
    });
    store.emit('channels');
    store.emit('mixer');
    if (select || used) store.emit('mixerSelection');
  }
  return routes;
}

/** A block or several separated rows move by one position without
 * changing the order of the other channels, their notes or their sends. */
export function moveChannels(store, ids, direction) {
  const list = store.project.channels;
  const selected = new Set(rackOrder(store, ids));
  if (direction !== -1 && direction !== 1) return false;
  if (selected.has(direction < 0 ? list[0] : list.at(-1))) return false;
  const next = list.slice();
  for (let j = 0; j < list.length; j++) {
    const i = direction < 0 ? j : list.length - 1 - j;
    if (selected.has(list[i])) [next[i], next[i + direction]] = [next[i + direction], next[i]];
  }
  store.transaction(() => { store.project.channels = next; });
  store.emit('channels');
  return true;
}

/** Copy all note properties, including muted steps, timing and chords.
 * The clipboard owns its data and never holds a live pattern reference. */
export function copyRows(store, ids, cut = false) {
  const channels = rackOrder(store, ids);
  const { notes } = store.currentPattern;
  const lists = channels.map((c) => notes[c.id] ?? []);
  const count = lists.reduce((n, list) => n + list.length, 0);
  if (!count) throw new RangeError('The selected rows have no notes to copy.');
  if (count > MAX_EDIT_NOTES) throw new RangeError('Select fewer notes to copy.');
  const parts = structuredClone(lists);
  if (cut) {
    store.transaction(() => { for (const ch of channels) delete notes[ch.id]; });
    store.emit('notes');
  }
  return parts;
}

export function pasteRows(store, ids, parts) {
  const channels = rackOrder(store, ids);
  if (!parts?.length) throw new RangeError('Copy steps from a channel first.');
  if (parts.length !== 1 && parts.length !== channels.length) {
    throw new RangeError('Select ' + parts.length + ' channels to paste these rows.');
  }
  const count = parts.reduce((n, list) => n + list.length, 0) * (parts.length === 1 ? channels.length : 1);
  if (count > MAX_EDIT_NOTES) throw new RangeError('Select fewer channels to paste these notes.');
  const { notes } = store.currentPattern;
  store.transaction(() => {
    channels.forEach(({ id }, i) => {
      const list = parts[parts.length === 1 ? 0 : i];
      if (list.length) notes[id] = structuredClone(list);
      else delete notes[id];
    });
  });
  store.emit('notes');
  return count;
}
