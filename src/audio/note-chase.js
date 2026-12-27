import { clipMuted, playlistSolo } from '../timeline.js';
import { channelAt } from './automation-playback.js';
import { secondsBetween } from './cliptime.js';

const EPS = 1e-6;
export const canResume = (ch) => !['drum', 'pads', 'sfx'].includes(ch.type) && !(ch.type === 'sf' && ch.bank === 128);

/**
 * Recover sustained voices when starting part-way into a song. The onset
 * must have occurred in an audible clip. That clip may have been cut since
 * the attack, or a later piece of the same pattern may overlap it. Looking
 * up the original repetition avoids re-attacking a split or trimmed note.
 * Swung attacks still in the future are due even on percussion channels.
 */
export function notesAtSeek(store, position, sd, map, { only, fallback, playHeld = true } = {}) {
  const p = store.project;
  const swing = (p.swing || 0) / 2;
  if (position <= EPS || (!playHeld && !swing)) return [];
  const tempo = map?.varies ? map : null;
  const solo = p.channels.some((c) => c.solo);
  const channels = new Map(p.channels.filter((c) => !c.mute && (!solo || c.solo)).map((c) => [c.id, c]));
  const sources = new Map(), events = [], slides = [];
  const starts = new Map();
  // Tempo automation ranges down to 10 BPM. A delayed attack can cross
  // a pattern boundary even when the unswung note would already be over.
  const maxSwing = swing * (tempo ? 15 / 10 : sd);
  const relative = (step) => secondsBetween(tempo, sd, position, step);

  function add(pattern, clip) {
    if (!pattern) return;
    let source = sources.get(pattern);
    if (!source) {
      const length = store.patternSteps(pattern);
      source = { length, parts: [], longest: 0 };
      for (const [id, list] of Object.entries(pattern.notes)) {
        const ch = channels.get(Number(id));
        if (!ch || !list?.length || (!swing && !(playHeld && canResume(ch)))) continue;
        const bends = [];
        source.parts.push({ ch, list, bends });
        for (const n of list) {
          source.longest = Math.max(source.longest, n.l);
          if (n.sl) bends.push(n);
        }
      }
      sources.set(pattern, source);
    }

    const { length, parts, longest } = source;
    const start = clip?.start ?? 0, offset = clip?.offset || 0;
    const end = clip ? Math.min(position, start + clip.len) : position;
    if (!parts.length || end <= start + EPS || length <= 0) return;
    const past = relative(end + longest) + maxSwing < 0;
    for (const { ch, list, bends } of parts) {
      const pitched = playHeld && canResume(ch);
      for (const n of past ? bends : list) {
        if (n.m) continue;
        let local = ((n.s - offset) % length + length) % length;
        if (local >= length - EPS) local = 0;
        const first = start + local;
        if (first >= end - EPS) continue;
        // Skip even billions of earlier repetitions in one operation.
        const repeat = Math.ceil((end - EPS - first) / length) - 1;
        const later = Math.floor(n.s + EPS) % 2 === 1 ? swing : 0;
        for (let i = repeat; i >= 0; i--) {
          const onset = first + i * length;
          const delta = relative(onset);
          const delay = delta + later * (tempo ? tempo.stepDur(Math.floor(onset + EPS)) : sd);
          const duration = secondsBetween(tempo, sd, onset, onset + n.l);
          const event = { ch, n, onset, delay, duration, clipId: clip?.id ?? 0 };
          if (delay >= -1e-9) events.push(event);
          else if (n.sl && pitched) {
            // Keep the last bend even when its ramp is already complete.
            slides.push(event);
            break;
          } else if (pitched && delay + duration > 1e-9) {
            events.push(event);
            starts.set(ch, Math.min(starts.get(ch) ?? Infinity, delay));
          }
          if (delta + duration + maxSwing <= 0 || !later) break;
        }
      }
    }
  }

  if (p.mode === 'pattern' || fallback) add(store.currentPattern);
  else {
    const audible = playlistSolo(p);
    const patterns = new Map(p.patterns.map((pattern) => [pattern.id, pattern]));
    for (const clip of p.playlist.clips) {
      if ((clip.type || 'pattern') !== 'pattern' || clip.start >= position - EPS ||
        (only && !only.has(clip.id)) || clipMuted(p, clip, audible)) continue;
      add(patterns.get(clip.pat), clip);
    }
  }
  for (const e of slides) if (starts.get(e.ch) <= e.delay) events.push(e);
  return events.sort((a, b) => a.delay - b.delay || Number(!!a.n.sl) - Number(!!b.n.sl));
}

export function resumeNotes(store, engine, lanes, events, time, until) {
  for (const { ch, n, onset, delay, duration, clipId } of events) {
    const elapsed = Math.max(0, -delay);
    const at = time + Math.max(0, delay);
    if (until != null && at >= until) continue;
    if (n.sl) {
      engine.playNote(ch, n.p, n.v, at, duration, n, elapsed);
      continue;
    }
    const remaining = Math.min(duration - elapsed, (until ?? Infinity) - at);
    if (remaining <= 0) continue;
    const voice = engine.playNote(channelAt(store, lanes, ch, onset), n.p, n.v, at, remaining, n, elapsed);
    if (voice && typeof voice === 'object' && store.project.mode === 'song') voice.clipId = clipId;
  }
}
