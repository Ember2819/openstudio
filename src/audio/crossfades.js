import { TempoMap } from '../tempo.js';
import { audioJoins, crossfade, crossfadePair } from './clipfades.js';
import { audibleEnd } from './cliptime.js';

export function audioEnd(store, tempo) {
  return (c) => audibleEnd(c, store.samples.get(c.sampleId)?.buffer?.duration, 15 / store.project.bpm, tempo.varies ? tempo : null);
}

/**
 * Only blend unambiguous two-way overlaps. A long underlying take can span
 * many shorter clips, so looking at adjacent clips alone isn't sufficient.
 * Keep the derived lengths out of the project and its undo frames.
 */
export function overlapLayout(store, tempo = new TempoMap(store, 'song')) {
  const { clips, autoCrossfades } = store.project.playlist;
  const effective = new Map(), behind = new Map(), automatic = new Map();
  const end = audioEnd(store, tempo);
  const entries = [];
  clips.forEach((c, order) => {
    if (c.type !== 'audio' || c.mute) return;
    const last = end(c);
    if (last > c.start) entries.push({ c, order, last });
  });
  entries.sort((a, b) => a.c.track - b.c.track || a.c.start - b.c.start);
  const copy = (c) => {
    if (!effective.has(c)) effective.set(c, { ...c });
    return effective.get(c);
  };
  const remember = (c, key, pair) => {
    if (!automatic.has(c)) automatic.set(c, {});
    automatic.get(c)[key] = pair;
  };
  // Retain the two latest ends. A contained third take can have ended
  // before the next valid transition, leaving its longer parent audible.
  let longest, second = -Infinity;
  for (let i = 0; i < entries.length; i++) {
    const b = entries[i], next = entries[i + 1];
    if (longest?.c.track !== b.c.track) { longest = b; second = -Infinity; continue; }
    const a = longest;
    const multiple = second > b.c.start + 1e-6 || next?.c.track === b.c.track && next.c.start < a.last - 1e-6;
    if (b.last > a.last) { longest = b; second = a.last; }
    else second = Math.max(second, b.last);
    if (multiple || a.last <= b.c.start || a.last >= b.last) continue;
    const pair = crossfadePair(a.c, b.c, (c) => c === a.c ? a.last : b.last);
    if (!pair) continue;
    const front = a.order > b.order ? a.c : b.c;
    if (!behind.has(front)) behind.set(front, []);
    behind.get(front).push({ back: front === a.c ? b.c : a.c, start: b.c.start, end: a.last });
    if (!autoCrossfades || a.c.manualFades || b.c.manualFades || a.c.fadeOut || b.c.fadeIn) continue;
    // An unfinished fade at the opposite edge belongs to a continuous
    // recording cut in two. Never crossfade across that internal seam.
    if (a.c.fadeInRange?.[1] < 1 || b.c.fadeOutRange?.[1] < 1) continue;
    crossfade({ left: copy(a.c), right: copy(b.c), overlap: pair.overlap }, 'smooth');
    remember(a.c, 'fadeOut', pair);
    remember(b.c, 'fadeIn', pair);
  }
  return { effective, behind, automatic };
}

/** Convert both sides together before editing one or splitting the source. */
export function fixCrossfade(layout, clip, key) {
  const pair = layout?.automatic.get(clip)?.[key];
  if (!pair) return;
  crossfade(pair, 'smooth');
  delete layout.automatic.get(pair.left).fadeOut;
  delete layout.automatic.get(pair.right).fadeIn;
}

export function automaticLayout(store, tempo) {
  return store.project.playlist.autoCrossfades ? overlapLayout(store, tempo) : null;
}

/** Include the other side when computing fades for isolated clip exports.
 * Whether that other recording is rendered is decided separately. */
export function playbackClips(store, only, tempo) {
  return audioJoins(store.project.playlist.clips, only, automaticLayout(store, tempo)?.effective);
}
