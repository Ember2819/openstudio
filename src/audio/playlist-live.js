import { clipMuted, playlistSolo } from '../timeline.js';
import { tempoClips } from '../tempo.js';
import { playbackClips } from './crossfades.js';
import { clipSource, startAudioClip } from './cliptime.js';

// The audio engine schedules a whole recording at its first audible step.
// Keep just the properties which can change the running sources. Renaming a
// track, changing a group or selecting a clip must not restart the audio.
export function playlistSources(store) {
  const p = store.project;
  const solo = playlistSolo(p);
  const audio = new Map(), notes = new Map();
  if (!p.playlist.clips.length) notes.set(0, { pat: p.selected.pattern }); // empty-song pattern preview
  const joins = playbackClips(store);
  for (const original of p.playlist.clips) {
    const clip = joins.has(original) ? joins.get(original) : original;
    if (!clip) continue;
    if (clip.type === 'auto' || clipMuted(p, clip, solo)) continue;
    if (clip.type !== 'audio') {
      const { id, pat, start, offset = 0, len } = clip;
      notes.set(id, { pat, start, offset, len });
      continue;
    }
    const sample = store.samples.get(clip.sampleId);
    if (!sample?.buffer) continue;
    const mixer = p.playlist.tracks[clip.track]?.mixer ?? 0;
    const key = [mixer, clip.start, clip.offset, clip.len, clip.gain, clip.pitch, clip.reverse,
      clip.fadeIn, clip.fadeInCurve, clip.fadeInRange, clip.fadeInTension,
      clip.fadeOut, clip.fadeOutCurve, clip.fadeOutRange, clip.fadeOutTension, clip.stretch?.mode, clip.stretch?.bpm].join('|');
    audio.set(clip.id, { clip, mixer, key, sample });
  }
  const tempo = audio.size ? JSON.stringify([p.bpm, ...tempoClips(store).map(({ clip, auto }) =>
    [clip.start, clip.len, clip.offset, auto.points])]) : null;
  return { audio, notes, tempo, joins };
}

/** Prepare the audible part of a seek before assigning its start time.
 * Otherwise even a single slow first decode can leave the song's queue
 * running ahead of the audio heard at the speakers. */
export function preparePlaylist(transport, step, horizon) {
  const { playlist, engine, tempo } = transport;
  if (!playlist?.audio.size || !engine.prepareAudio) return;
  const map = tempo.varies ? tempo : null;
  const until = tempo.stepAt(tempo.timeAt(step) + horizon);
  for (const { clip, sample } of playlist.audio.values()) {
    if (clip.start >= until || clip.start + clip.len <= step || !(clip.stretch || clip.pitch || clip.reverse)) continue;
    const from = Math.max(clip.start, step);
    const source = clipSource(engine, clip, sample, from, tempo.stepDur(from), map);
    if (source) engine.prepareAudio(source);
  }
}

/** Replace changed playlist sources without seeking, resetting effects or interrupting a take. */
export function refreshPlaylist(transport) {
  const { engine, store, queue, playlist } = transport;
  if (!transport.playing || transport.mode !== 'song' || !playlist || !engine.cutPlaylist) return;
  const next = playlistSources(store);
  transport.playlist = next;
  const cut = new Set(), restart = new Set();
  const patterns = new Set(), keepPlaying = new Set();
  for (const id of playlist.notes.keys()) if (!next.notes.has(id)) cut.add(id);
  for (const [id, part] of next.notes) {
    const old = playlist.notes.get(id);
    if (old && old.pat === part.pat && old.start === part.start && old.offset === part.offset) {
      if (old.len === part.len) continue;
      // A split or right trim revises the *future* onsets. Let a note
      // already played at its original time ring out as it would offline.
      keepPlaying.add(id);
    }
    if (old) cut.add(id);
    patterns.add(id);
  }
  for (const id of playlist.audio.keys()) if (!next.audio.has(id)) cut.add(id);
  for (const [id, source] of next.audio) {
    const prior = playlist.audio.get(id);
    if (prior && source.key === prior.key && source.sample === prior.sample && next.tempo === playlist.tempo) continue;
    if (prior) cut.add(id);
    restart.add(id);
  }
  const now = transport.ctx.currentTime;
  if (cut.size) engine.cutPlaylist(cut, now, keepPlaying);
  if (!restart.size && !patterns.size) return;

  // Refill the audio already scheduled in the look-ahead window, including
  // any loop boundary. The next ordinary tick takes over after the last span.
  const tempo = transport.tempo.varies ? transport.tempo : null;
  const lengths = new Map();
  let first = true;
  for (const q of queue) {
    // An odd sixteenth may have swung into the next scheduling span.
    if (patterns.size && q.time + (q.to - q.step + (store.project.swing || 0) / 2) * q.dur >= now)
      transport.refillNotes(q, patterns, now, lengths);
    const from = q.step + Math.max(0, now - q.time) / q.dur;
    if (from >= q.to - 1e-6) continue;
    if (restart.size && !first && q.jump) engine.cutPlaylist(restart, q.time);
    for (const id of restart) {
      const { clip, sample, mixer } = next.audio.get(id);
      if (!first && !q.jump && clip.start < q.step - 1e-6) continue;
      const lo = Math.max(from, clip.start);
      if (Math.min(q.to, clip.start + clip.len) <= lo + 1e-6) continue;
      startAudioClip(engine, clip, sample, mixer, q.time + (lo - q.step) * q.dur, lo, transport.tempo.stepDur(lo), tempo);
    }
    first = false;
  }
}
