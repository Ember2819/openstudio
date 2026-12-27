// Tempo map: the tempo at any step of the song, and where each step falls in time.
//
// The project tempo (`project.bpm`) holds everywhere unless the playlist has tempo automation clips
// (automation target { kind: 'tempo' }). Inside such a clip the tempo follows its curve; after a clip ends the tempo
// stays at the clip's last value until the next one starts, like a knob left where the automation put it. Pattern mode
// always plays at the project tempo. The tempo is constant within a step (a 16th note), which is fine-grained enough
// for ramps and keeps scheduling simple.
import { STEPS_PER_BEAT } from './state.js';
import { segmentBreaks } from './automationcurve.js';
import { curveAt, normToValue } from './automation.js';

/** Tempo automation clips that are playing (not muted, on an unmuted track), sorted by start. */
export function tempoClips(store) {
  const proj = store.project;
  const out = [];
  for (const c of proj.playlist.clips) {
    if (c.type !== 'auto' || c.mute || proj.playlist.tracks[c.track]?.mute) continue;
    const auto = store.automation(c.autoId);
    if (auto?.target?.kind === 'tempo') out.push({ clip: c, auto });
  }
  return out.sort((a, b) => a.clip.start - b.clip.start);
}

// Rightmost item whose position is at or before the query. Later clips win ties.
function previous(items, value, position) {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (position(items[mid]) <= value) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

/** Tempo (BPM) at a step, given the sorted tempo clips. */
export function bpmAt(store, step, clips, mode = store.project.mode) {
  const proj = store.project;
  if (mode !== 'song' || !clips.length) return proj.bpm;
  const hit = clips[previous(clips, step + 1e-9, (c) => c.clip.start)];
  if (!hit) return proj.bpm;
  const { clip, auto } = hit;
  const local = Math.min(step, clip.start + clip.len) - clip.start + (clip.offset || 0);
  return normToValue(store, auto.target, curveAt(auto.points, local));
}

// Boundaries of monotone spans, including the constant sections between clips.
// MIDI export and audio rendering can both skip long gaps and held values.
export function tempoCuts(clips) {
  const cuts = new Set([0]);
  const cut = (s) => cuts.add(Math.ceil(s - 1e-9));
  for (const { clip, auto } of clips) {
    cut(clip.start);
    cut(clip.start + clip.len);
    const inside = (x) => {
      const local = x - (clip.offset || 0);
      if (local > 0 && local < clip.len) cut(clip.start + local);
    };
    for (let i = 0; i < auto.points.length; i++) {
      const a = auto.points[i], b = auto.points[i + 1];
      inside(a.x);
      if (b && a.curve) for (const x of segmentBreaks(a, b)) inside(x);
    }
  }
  return [...cuts].sort((a, b) => a - b);
}

// Prioritize exact sums on short ramps, then share the remaining space
// between large ones. A wave can add dozens of turns to a single clip.
function runLimit(sizes) {
  let budget = 1 << 20;
  if (sizes.reduce((sum, n) => sum + n, 0) <= budget) return budget;
  sizes.sort((a, b) => a - b);
  for (let i = 0; i < sizes.length; i++) {
    const limit = Math.floor(budget / (sizes.length - i));
    if (sizes[i] >= limit) return Math.max(1, limit);
    budget -= sizes[i];
  }
  return budget;
}

/**
 * Cached tempo map for a store. Rebuilt lazily whenever the project changed (the store's revision counter), the
 * tempo was changed, or the transport mode flipped.
 */
export class TempoMap {
  // Playlist edits always use song time, even while previewing a pattern.
  constructor(store, mode = null) {
    this.store = store;
    this.mode = mode;
    this.key = '';
    this.clips = [];
    this.runs = null;
  }

  _refresh() {
    const p = this.store.project;
    const key = `${this.store.rev}|${p.bpm}|${p.mode}`;
    if (key === this.key) return;
    this.key = key;
    this.clips = tempoClips(this.store);
    this.runs = null;
  }

  /** Does the tempo change anywhere? */
  get varies() { this._refresh(); return (this.mode ?? this.store.project.mode) === 'song' && this.clips.length > 0; }

  bpm(step) { this._refresh(); return bpmAt(this.store, Math.floor(step + 1e-9), this.clips, this.mode ?? this.store.project.mode); }

  /** Length of one step (seconds) at `step`. */
  stepDur(step) { return 60 / this.bpm(step) / STEPS_PER_BEAT; }

  // Split at clip boundaries and keyframes. Between them the curve is monotone,
  // so matching first and last durations mean the whole run is constant. Only
  // actual ramps need per-step sums, even in projects with hours of empty space.
  _index() {
    if (this.runs) return this.runs;
    const starts = tempoCuts(this.clips);
    const sizes = [];
    const runs = starts.map((start, i) => {
      const end = starts[i + 1] ?? Infinity;
      const dur = this.stepDur(start);
      if (end === Infinity || dur === this.stepDur(end - 1)) return { start, dur };
      sizes.push(end - start);
      return { start, end };
    });
    const limit = runLimit(sizes);
    let time = 0;
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const { start, end, dur } = run;
      run.time = time;
      if (dur != null) {
        if (i + 1 < runs.length) time += dur * (runs[i + 1].start - start);
        continue;
      }
      // On extremely long ramps, sample each block at its midpoint.
      const stride = Math.ceil((end - start) / limit);
      const sums = new Float64Array(Math.ceil((end - start) / stride) + 1);
      for (let j = 1; j < sums.length; j++) {
        const a = start + (j - 1) * stride;
        const n = Math.min(stride, end - a);
        const bpm = bpmAt(this.store, a + (n - 1) / 2, this.clips, this.mode ?? this.store.project.mode);
        sums[j] = sums[j - 1] + n * 60 / bpm / STEPS_PER_BEAT;
      }
      run.sums = sums;
      run.stride = stride;
      time += sums.at(-1);
    }
    return this.runs = runs;
  }

  /** Seconds from the song start to `step` (fractional steps allowed). */
  timeAt(step) {
    if (!Number.isFinite(step)) throw new RangeError('Step must be finite');
    if (!this.varies) return (step * 60) / this.store.project.bpm / STEPS_PER_BEAT;
    if (step <= 0) return step * this.stepDur(0);
    const runs = this._index();
    const r = runs[previous(runs, step, (x) => x.start)];
    if (!r.sums) return r.time + (step - r.start) * r.dur;
    const i = Math.floor((step - r.start) / r.stride);
    const a = r.start + i * r.stride;
    const f = (step - a) / Math.min(r.stride, r.end - a);
    return r.time + r.sums[i] + f * (r.sums[i + 1] - r.sums[i]);
  }

  /** Audio clips end at the last frame, including under a tempo ramp. */
  stepsForDuration(start, seconds, offset = 0) {
    const length = this.stepAt(this.timeAt(start - offset) + seconds) - start;
    return Math.max(1e-6, Math.round(length * 1e6) / 1e6);
  }

  /** The (fractional) step that sounds `seconds` after the song start. */
  stepAt(seconds) {
    if (!Number.isFinite(seconds)) throw new RangeError('Seconds must be finite');
    if (!this.varies) return (seconds * this.store.project.bpm * STEPS_PER_BEAT) / 60;
    if (seconds <= 0) return 0;
    const runs = this._index();
    const r = runs[previous(runs, seconds, (x) => x.time)];
    if (!r.sums) return r.start + (seconds - r.time) / r.dur;
    const local = seconds - r.time;
    const i = previous(r.sums, local, (x) => x);
    if (i === r.sums.length - 1) return r.end;
    const a = r.start + i * r.stride;
    const f = (local - r.sums[i]) / (r.sums[i + 1] - r.sums[i]);
    return a + f * Math.min(r.stride, r.end - a);
  }
}
