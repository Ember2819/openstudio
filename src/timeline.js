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

// A placed recording follows the lane unless its own output is pinned.
// Zero is a deliberate direct-to-master route, distinct from inheriting.
export const clipMixer = (project, clip) => clip.mixer ?? project.playlist.tracks[clip.track]?.mixer ?? 0;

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


/**
 * The inverse of the piano roll's local playhead, including clips cut mid-
 * pattern. Prefer the current repetition of an audible instance. Otherwise
 * choose the nearest occurrence without walking potentially billions of loops.
 */
export function patternSongStep(project, id, length, step, clock) {
  const solo = playlistSolo(project);
  let nearest = null, distance = Infinity;
  for (const clip of project.playlist.clips) {
    if ((clip.type || 'pattern') !== 'pattern' || clip.pat !== id || clipMuted(project, clip, solo)) continue;
    const offset = clip.offset ?? 0;
    const local = ((step - offset) % length + length) % length;
    const relative = Math.abs(local - length) < 1e-6 ? 0 : local;
    if (relative >= clip.len - 1e-6) continue;
    const first = clip.start + relative;
    const lastLoop = Math.floor((clip.len - relative - 1e-6) / length);
    const inside = clock >= clip.start && clock < clip.start + clip.len;
    const loop = inside
      ? Math.floor((clock - clip.start + offset) / length) - Math.floor((relative + offset) / length)
      : Math.round((clock - first) / length);
    const at = first + Math.min(lastLoop, Math.max(0, loop)) * length;
    if (inside) return at;
    const gap = Math.abs(at - clock);
    if (gap < distance) { distance = gap; nearest = at; }
  }
  return nearest;
}
