// The public track number is always the current position. Stable identities
// let the running audio graph, monitoring and editor follow the same strips
// through undo, redo and multi-edit snapshots. Old projects use identity order.
export const stripId = (project, i) => project.mixerOrder?.[i] ?? i;
export const stripIndex = (project, id) => project.mixerOrder?.indexOf(id) ?? id;

export function validMixerOrder(p, savedLength = p.mixer.length) {
  const order = p.mixerOrder;
  return Array.isArray(order) && order.length === savedLength && savedLength <= p.mixer.length && order[0] === 0 &&
    order.every((i) => Number.isInteger(i) && i >= 0 && i < order.length) && new Set(order).size === order.length;
}

/** Old number -> new number. Shift even disjoint selections by the same
 * distance, filling the gaps with unselected strips in their original order. */
export function mixerMove(mixer, tracks, shift) {
  const selected = new Set(tracks);
  if (!selected.size || selected.size !== tracks.length || !Number.isInteger(shift)) throw new RangeError('Select distinct mixer inserts to move.');
  const dest = new Array(mixer.length);
  for (const i of selected) {
    if (!Number.isInteger(i) || i <= 0 || !mixer[i]) throw new RangeError('Only inserts can move. The master is fixed.');
    if (i + shift <= 0 || !mixer[i + shift]) throw new RangeError('The selection would go past the first or last insert.');
    dest[i] = i + shift;
  }
  let next = 0;
  for (let i = 0; i < mixer.length; i++) {
    if (selected.has(i)) continue;
    while (selected.has(next - shift)) next++;
    dest[i] = next++;
  }
  return dest;
}

function remapSends(sends, dest) {
  return Object.fromEntries(Object.entries(sends).map(([key, value]) => [Number.isInteger(dest[key]) ? dest[key] : key, value]));
}

export function moveInserts(store, tracks, shift) {
  const p = store.project;
  const dest = mixerMove(p.mixer, tracks, shift);
  if (!shift) return dest;
  store.transaction(() => {
    const order = [], mixer = [];
    p.mixer.forEach((m, i) => {
      const to = dest[i];
      order[to] = stripId(p, i);
      mixer[to] = m;
      if (m.name === `Insert ${i}`) m.name = `Insert ${to}`;
      m.sends = remapSends(m.sends, dest);
      if (m.autoMix?.sends && typeof m.autoMix.sends === 'object') m.autoMix.sends = remapSends(m.autoMix.sends, dest);
      for (const fx of m.fx) {
        if (fx?.type !== 'sidechain' && fx?.type !== 'vocoder') continue;
        const source = Math.round(fx.params.source);
        if (dest[source] != null) fx.params.source = dest[source];
      }
    });
    if (order.every((id, i) => id === i)) delete p.mixerOrder;
    else p.mixerOrder = order;
    p.mixer = mixer;
    p.selected.mixer = dest[p.selected.mixer];
    for (const ch of p.channels) {
      ch.mixer = dest[ch.mixer];
      for (const pad of ch.pads ?? []) if (pad.mixer != null) pad.mixer = dest[pad.mixer];
    }
    for (const lane of p.playlist.tracks) lane.mixer = dest[lane.mixer];
    for (const c of p.playlist.clips) if (c.type === 'audio' && c.mixer != null) c.mixer = dest[c.mixer];
    const targets = new Set([...p.automations, ...p.controllerLinks].map((b) => b.target));
    for (const t of targets) {
      if (!['fx', 'slotMix', 'send', 'mixer'].includes(t.kind)) continue;
      if (Number.isInteger(t.track) && dest[t.track] != null) t.track = dest[t.track];
      if (t.kind === 'send' && Number.isInteger(t.to) && dest[t.to] != null) t.to = dest[t.to];
    }
  });
  store.emit('project', { history: true, mixerMove: true });
  return dest;
}
