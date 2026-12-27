// Step arithmetic uses a 1e-6 tolerance. Keep enough precision to distinguish
// adjacent steps and their fractional positions, even after adding an offset.
export const MAX_STEP = 2 ** 31 - 1;

export function checkStep(step) {
  if (!Number.isFinite(step) || step < 0 || step > MAX_STEP) throw new RangeError('Position outside the timeline range (0–' + MAX_STEP + ' steps)');
  return step;
}

export function checkClipTime(c) {
  checkStep(c.start);
  checkStep(c.offset ?? 0);
  if (!(c.len > 0)) throw new RangeError('A playlist clip needs a positive length in steps');
  checkStep(c.start + c.len);
}

/** Check imported and computed positions before they reach the scheduler. */
export function checkTimeline(store) {
  const p = store.project;
  if (p.loop) { checkStep(p.loop.start); checkStep(p.loop.end); }
  for (const m of p.markers) checkStep(m.step);
  for (const a of p.automations) {
    checkStep(a.len);
    for (const pt of a.points) checkStep(pt.x);
  }
  for (const c of p.playlist.clips) checkClipTime(c);
  for (const pat of p.patterns) {
    checkStep(pat.bars * store.barSteps);
    for (const list of Object.values(pat.notes)) for (const n of list) {
      checkStep(n.s);
      checkStep(n.s + n.l);
      if (!(n.l > 0)) throw new RangeError('A note needs a positive length in steps');
    }
  }
}

export const playlistSolo = (project) => project.playlist.tracks.some((track) => track.solo);

// Solo isolates sound sources. Tempo and parameter automation on separate lanes
// still shape those sources unless their own clip or lane is muted.
export function clipMuted(project, clip, solo = playlistSolo(project)) {
  const lane = project.playlist.tracks[clip.track];
  return !!(clip.mute || lane?.mute || (solo && clip.type !== 'auto' && !lane?.solo));
}

/** Notes of one channel across the song (or the current pattern), in steps. Muted and slide notes are left out. */
export function* channelEvents(store, ch, song, lengths) {
  const p = store.project;
  if (ch.mute || (!ch.solo && p.channels.some((c) => c.solo))) return;
  const delay = (n) => Math.floor(n.s + 1e-6) % 2 === 1 ? (p.swing || 0) * 0.5 : 0;
  if (!song) {
    for (const n of store.currentPattern.notes[ch.id] || []) if (!n.m && !n.sl) yield { n, s: n.s + delay(n) };
    return;
  }
  const solo = playlistSolo(p);
  for (const clip of p.playlist.clips) {
    if ((clip.type || 'pattern') !== 'pattern' || clipMuted(p, clip, solo)) continue;
    const pat = store.pattern(clip.pat);
    const list = pat?.notes[ch.id];
    if (!list?.length) continue;
    if (!lengths.has(pat)) lengths.set(pat, store.patternSteps(pat));
    const len = lengths.get(pat);
    for (const n of list) {
      if (n.m || n.sl) continue;
      // Start at the first audible repetition, even after trimming many loops.
      const first = ((n.s - (clip.offset || 0)) % len + len) % len;
      for (let t = first; t < clip.len - 1e-6; t += len) yield { n, s: clip.start + t + delay(n) };
    }
  }
}
