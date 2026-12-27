import { clipMuted, playlistSolo } from '../timeline.js';
import { padAudible } from './pads.js';
import { notesAtSeek } from './note-chase.js';
import { TempoMap } from '../tempo.js';
import { mixerRouting } from './routing.js';

/** Static sources and their downstream mixer paths for one offline pass.
 * Keep the original mixer topology when deciding solo and feedback safety.
 * A vocoder's key can pass its sibilance through even with no carrier. */
export function renderPlan(store, from, to, only = null, tempo = new TempoMap(store)) {
  const p = store.project;
  const tracks = new Set([0]), channels = new Set(), samples = new Set();
  const patterns = new Set();
  if (p.mode === 'song') {
    const solo = playlistSolo(p);
    const controls = new Map(p.automations.map((a) => [a.id, a.target]));
    for (const c of p.playlist.clips) {
      if (clipMuted(p, c, solo)) continue;
      if (c.type === 'auto') {
        // Preserve effect setters, including a chased value when starting
        // in the middle of the song. Automation lanes do not obey clip solo.
        const target = controls.get(c.autoId);
        if (target?.kind === 'fx' && !p.mixer[target.track]?.bypass && p.mixer[target.track]?.fx[target.slot]?.on) tracks.add(target.track);
        continue;
      }
      if (only && !only.has(c.id)) continue;
      if (c.start >= to || c.start + c.len <= from) continue;
      if (c.type === 'audio') {
        samples.add(c.sampleId);
        tracks.add(p.playlist.tracks[c.track]?.mixer ?? 0);
      } else patterns.add(c.pat);
    }
  } else patterns.add(store.currentPattern?.id);

  // The scheduler still reads every part to determine the repeat length.
  // Only a non-muted onset needs a channel path and its sample data.
  const carry = notesAtSeek(store, from, tempo.stepDur(from), tempo, { only });
  const parts = new Set(carry.filter((e) => !e.n.sl).map((e) => e.ch.id));
  for (const pattern of p.patterns) {
    if (!patterns.has(pattern.id)) continue;
    for (const [id, list] of Object.entries(pattern.notes)) {
      if (list?.some((n) => !n.m && !n.sl)) parts.add(Number(id));
    }
  }
  const solo = p.channels.some((c) => c.solo);
  for (const c of p.channels) {
    if (c.mute || (solo && !c.solo) || !parts.has(c.id)) continue;
    tracks.add(c.mixer);
    channels.add(c.id);
    for (const pad of c.pads ?? []) {
      if (pad.mixer != null) tracks.add(pad.mixer);
      if (!padAudible(c.pads, pad)) continue;
      for (const layer of pad.layers) if (layer.sampleId != null) samples.add(layer.sampleId);
    }
    if (c.type !== 'sampler') continue;
    if (c.sampleId != null && !c.zones?.length) samples.add(c.sampleId);
    for (const z of c.zones ?? []) samples.add(z.sampleId);
  }
  const routing = mixerRouting(p.mixer);
  const keyed = new Map();
  for (const [slot, source] of routing.keys) {
    const dest = Number(slot.split(':')[0]);
    if (!keyed.has(source)) keyed.set(source, []);
    keyed.get(source).push(dest);
  }
  // Set iterators also visit new entries. Nested buses and shared returns
  // are each traversed once, independent of their order in the mixer.
  for (const i of tracks) {
    for (const dest of Object.keys(p.mixer[i].sends)) tracks.add(Number(dest));
    for (const dest of keyed.get(i) ?? []) tracks.add(dest);
  }
  return { channels, samples, tracks, routing, carry };
}
