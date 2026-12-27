import { defaultEffectParams } from './audio/effects.js';
import { feedbackSources } from './audio/routing.js';

export function newSlot(store, track, type, source) {
  const params = defaultEffectParams(type);
  if (type === 'sidechain' || type === 'vocoder') {
    const { mixer } = store.project;
    const blocked = feedbackSources(mixer, track);
    const available = (i) => i > 0 && !blocked.has(i);
    params.source = source ?? [...store.usedMixerTracks()].find(available) ?? mixer.findIndex((_, i) => available(i));
    if (params.source < 1) throw new RangeError('There is no available key input for this track.');
  }
  return { type, on: true, params };
}

export const feeds = (m, to) => to ? m.sends[to] != null : m.master !== false;

/** Plan the complete routing change before touching any route or link.
 * "Only" changes the audible destinations but keeps the destination's
 * existing gain, including deliberate zeroes, and its linked controls. */
export function routeInserts({ store, engine }, from, to, action) {
  const { mixer } = store.project;
  if (!from.length || new Set(from).size !== from.length) throw new RangeError('Select distinct source inserts.');
  if (!Number.isInteger(to) || !mixer[to]) throw new RangeError('Choose a destination track.');
  if (!['add', 'remove', 'only', 'sidechain'].includes(action)) throw new RangeError('Unknown mixer route action.');
  const blocked = action === 'remove' ? null : feedbackSources(mixer, to);
  for (const i of from) {
    if (!Number.isInteger(i) || !mixer[i] || i === 0 || i === to) throw new RangeError('Choose a source insert different from the destination.');
    if (blocked?.has(i)) throw new RangeError(`Routing insert ${i} to ${to} would create a feedback loop.`);
  }
  if (action === 'sidechain') {
    const bus = mixer[to];
    if (bus.bypass) throw new RangeError('Enable the destination’s effects before adding a sidechain.');
    const existing = (i) => bus.fx.findIndex((fx) => fx?.type === 'sidechain' && fx.params.source === i);
    const free = bus.fx.flatMap((fx, slot) => fx ? [] : [slot]);
    const slots = from.map((i) => {
      const k = existing(i);
      if (k >= 0) return k;
      if (!free.length) throw new RangeError('The destination needs one free slot per new sidechain.');
      return free.shift();
    });
    store.transaction(() => {
      slots.forEach((slot, k) => {
        if (bus.fx[slot]) bus.fx[slot].on = true;
        else bus.fx[slot] = { type: 'sidechain', on: true, params: { ...defaultEffectParams('sidechain'), source: from[k] } };
      });
    });
    engine.syncFx(to);
    store.emit('mixer');
    return { from, to, action, slots };
  }
  const removed = new Map();
  const on = action !== 'remove';
  store.transaction(() => {
    for (const i of from) {
      const m = mixer[i];
      if (action === 'only') {
        for (const d of Object.keys(m.sends).map(Number)) {
          if (d === to) continue;
          delete m.sends[d];
          if (!removed.has(i)) removed.set(i, new Set());
          removed.get(i).add(d);
        }
        if (to) m.master = false;
      }
      if (to === 0) {
        if (on) delete m.master; else m.master = false;
      } else if (on) m.sends[to] ??= 0.8;
      else if (feeds(m, to)) {
        delete m.sends[to];
        removed.set(i, new Set([to]));
      }
    }
    if (removed.size) store.removeBindings((t) => t.kind === 'send' && removed.get(t.track)?.has(t.to));
  });
  store.emit('mixer');
  return { from, to, action, removed: [...removed].flatMap(([track, targets]) => [...targets].map((to) => ({ from: track, to }))) };
}
