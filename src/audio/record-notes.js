import { MAX_STEP, clipMuted, playlistSolo } from '../timeline.js';

export const RECORD_TIMING = [
  ['free', 'As played'], ['both', 'Snap start and end'], ['start', 'Snap start only'],
  ['end', 'Snap end only'], ['shift', 'Snap start, keep duration'], ['steps', 'Record as steps'],
];

const precise = (v) => Math.round(v * 1e6) / 1e6;
const snapRound = (v, size) => size ? Math.round(v / size) * size : v;
const shortest = 1 / 96; // 384 pulses per quarter note

/** Resolve both endpoints against the original performance, even when
 * shifting the start carries a note across a pattern or loop boundary. */
export function recordTiming(start, duration, mode, size) {
  if (mode === 'steps') return { start: Math.round(start), length: 1 };
  const grid = mode === 'free' ? 0 : size;
  const s = mode === 'end' ? start : snapRound(start, grid);
  const end = start + duration;
  const e = mode === 'shift' ? s + duration : mode === 'start' ? end : snapRound(end, grid);
  const min = grid && (mode === 'both' || mode === 'end') && e <= s ? grid : shortest;
  return { start: precise(s), length: precise(Math.max(min, e - s)) };
}

export function patternLocation(transport, len, pos = transport.position()) {
  const { store } = transport;
  const pat = store.currentPattern;
  if (transport.effectiveMode === 'pattern') return { pat, len, pos: pos % len, ghost: false };
  const project = store.project, solo = playlistSolo(project);
  let first = null;
  const wrap = (c) => ((pos - c.start + (c.offset ?? 0)) % len + len) % len;
  for (const c of project.playlist.clips) {
    if ((c.type || 'pattern') !== 'pattern' || c.pat !== pat.id || clipMuted(project, c, solo)) continue;
    if (pos >= c.start && pos < c.start + c.len) return { pat, len, pos: wrap(c), ghost: false, clip: c };
    if (!first || c.start < first.start) first = c;
  }
  return { pat, len, pos: first ? wrap(first) : pos % len, ghost: true };
}

export class NoteRecorder {
  constructor(transport) {
    this.transport = transport;
    this.store = transport.store;
    this.held = new Map();
    this.reset();
  }

  reset() {
    this.held.clear();
    this.monitor = new WeakMap();
    this.end();
  }

  end() {
    for (const key of this.held.keys()) this.release(key);
    this.undo = null;
    this.placements = new Map();
    this.anchor = null;
  }

  // Group a performance into one undo. If the user edits something else
  // during recording, subsequent notes must leave that edit independent.
  checkpoint() {
    const store = this.store;
    if (!this.undo || this.undo !== store.undoStack.at(-1)) {
      store.checkpoint();
      this.undo = store.undoStack.at(-1);
    }
    store.dirty = true;
  }

  destination(ch, position) {
    const { store, transport } = this;
    const p = store.project, { clips, tracks } = p.playlist;
    const pat = store.currentPattern;
    const loc = patternLocation(transport, store.patternSteps(pat), position);
    if (transport.mode === 'pattern') return loc;
    const prior = this.placements.get(pat);
    if (prior && clips.includes(prior) && prior.pat === pat.id && position >= prior.start &&
        (!loc.clip || loc.clip === prior) && !clipMuted(p, prior)) {
      return { pat, clip: prior, pos: position - prior.start + (prior.offset ?? 0), grow: true };
    }
    if (loc.clip) {
      if (!loc.clip.offset && !Object.values(pat.notes).some((notes) => notes.length)) {
        this.placements.set(pat, loc.clip);
        return { ...loc, pos: position - loc.clip.start, grow: true };
      }
      return loc;
    }
    // No audible instance. Preserve all existing repetitions and muted
    // clips by starting a distinct pattern if this one has other uses.
    const used = clips.some((c) => c.pat === pat.id);
    const target = used ? store._addPattern(ch.name + ' take') : pat;
    const range = transport.punchRange;
    const start = Math.max(range?.start ?? 0, Math.min(this.anchor ?? transport.resumeStep, position));
    const offset = !used && Object.values(pat.notes).some((notes) => notes.length)
      ? (start % store.patternSteps(pat)) : 0;
    const len = Math.min((range?.end ?? MAX_STEP) - start, Math.max(store.patternSteps(target), position - start + 1));
    const solo = playlistSolo(p);
    const free = store.freePlaylistTracks(start, len, { solo });
    const track = free[0] ?? tracks.findLastIndex((t) => !t.mute && (!solo || t.solo));
    const clip = store.addClip({ pat: target.id, track: Math.max(0, track), start, offset, len });
    if (solo && free.length) tracks[track].solo = true;
    this.placements.set(target, clip);
    if (used) p.selected.pattern = target.id;
    return { pat: target, clip, pos: position - start + offset, created: true, selected: used, grow: true };
  }

  press(ch, pitch, velocity, key, time = this.transport.ctx.currentTime) {
    const { transport, store } = this;
    const position = transport.position(false, time);
    const elapsed = transport.position(true, time);
    const range = transport.punchRange;
    if (position >= MAX_STEP || store.channel(ch.id) !== ch) return;
    if (range && (position < range.start || position >= range.end - 1e-6)) return;
    this.release(key);
    this.checkpoint();
    const target = this.destination(ch, position);
    const { pat, clip, pos, len, grow } = target;
    const mode = transport.recordTiming;
    const grid = transport.recordGrid?.() ?? 0;
    const timing = recordTiming(pos, 0, mode, grid);
    // Snapping across a punch boundary must not put the note on an
    // inaudible step or alter music outside the requested interval.
    const at = position + (timing.start - pos);
    if (at < (range?.start ?? 0) || at >= (range?.end ?? MAX_STEP) - 1e-6) timing.start = pos;
    const s = grow ? timing.start : timing.start % len;
    const step = timing.start - pos;
    const limit = (range?.end ?? MAX_STEP) - (position + step);
    const note = store.addNote(pat, ch.id, { p: pitch, s, l: Math.min(timing.length, limit), v: velocity });
    // The live input already sounded this stroke. If a snap moved the
    // onset forward, suppress only its first scheduled echo.
    this.monitor.set(note, elapsed + step);
    const open = { note, limit, start: elapsed, pat, clip: grow ? clip : null, position: position + step, ch: ch.id, pos, grid, mode };
    this.held.set(key, open);
    const grown = this.extend(open);
    if (target.selected) { store.emit('patterns'); store.emit('selection'); }
    if (target.created || grown) store.emit('playlist');
    store.emit('notes');
  }

  extend({ note, clip, position }) {
    if (!clip || !this.store.project.playlist.clips.includes(clip)) return false;
    const end = Math.min(MAX_STEP, position + note.l);
    if (end <= clip.start + clip.len + 1e-6) return false;
    clip.len = end - clip.start;
    return true;
  }

  release(key) {
    const open = this.held.get(key);
    if (!open) return;
    this.held.delete(key);
    const { pat, ch, note, start, pos, mode, grid } = open;
    if (!pat.notes[ch]?.includes(note) || !this.store.project.patterns.includes(pat)) return;
    const timing = recordTiming(pos, this.transport.position(true) - start, mode, grid);
    const length = Math.min(timing.length, open.limit);
    if (length === note.l) return;
    this.checkpoint();
    note.l = length;
    this.store.normalizePattern(pat);
    if (this.extend(open)) this.store.emit('playlist');
    this.store.emit('notes');
  }
}
