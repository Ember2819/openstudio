// Offline measurement of single channels ("stems") for agents: render a stretch of the song once per channel and
// report how loud, how bright and how much of the mix it is. Shared by render_audio (stems) and auto_mix.
import { renderSteps } from '../audio/render.js';
import { TempoMap } from '../tempo.js';
import { automaticLayout } from '../audio/crossfades.js';
import { clipMixer, clipMuted, playlistSolo } from '../timeline.js';
import { flattenSong } from './music/critique.js';
import { spectrum, BANDS } from './analysis.js';

export const toDb = (x) => (x <= 1e-9 ? -120 : 20 * Math.log10(x));

export function levelsOf(buf) {
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let sq = 0, peak = 0;
  for (let i = 0; i < L.length; i++) { sq += (L[i] * L[i] + R[i] * R[i]) / 2; peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
  return { rmsDb: toDb(Math.sqrt(sq / L.length)), peakDb: toDb(peak), rms: Math.sqrt(sq / L.length) };
}

function audioClips(store) {
  const p = store.project;
  if (p.mode !== 'song') return [];
  const solo = playlistSolo(p);
  return p.playlist.clips.filter((c) => c.type === 'audio' && c.gain !== 0 && !clipMuted(p, c, solo));
}

/** Playback sources that can actually start or resume inside this interval. */
export function stemSources(store, { from, to }, { notes } = flattenSong(store)) {
  const p = store.project;
  const channels = p.channels.filter((ch) => notes.get(ch.id)?.some((n) => n.s >= from && n.s < to));
  const lanes = new Map();
  for (const c of audioClips(store)) {
    if (c.start >= to || c.start + c.len <= from) continue;
    if (!lanes.has(c.track)) lanes.set(c.track, new Set());
    lanes.get(c.track).add(clipMixer(p, c));
  }
  for (const [lane, outputs] of [...lanes].sort(([a], [b]) => a - b)) {
    const track = p.playlist.tracks[lane];
    for (const mixer of [...outputs].sort((a, b) => a - b)) {
      const name = outputs.size > 1 ? track.name + ' · ' + p.mixer[mixer].name : track.name;
      channels.push({ lane, name, mixer, type: 'audio' });
    }
  }
  return channels;
}

export const stemLabel = (source) => source.lane == null ? { channel: source.id } : { playlistTrack: source.lane, mixer: source.mixer };

/** The window (in steps) with the most going on: `bars` bars of the song, or all of it when it is shorter. */
export function busiestWindow(store, bars = 4, { notes, steps } = flattenSong(store)) {
  const bar = store.barSteps;
  const total = Math.max(1, Math.ceil(steps / bar));
  if (total <= bars) return { from: 0, to: Math.max(bar, steps) };
  // A hit in bar b contributes to windows starting at b - bars + 1 through b.
  // Only visit starts where the sum changes, even in a very sparse playlist.
  const changes = new Map();
  const bump = (at, value) => changes.set(at, (changes.get(at) ?? 0) + value);
  for (const list of notes.values()) for (const n of list) {
    const b = Math.min(total - 1, Math.floor(n.s / bar));
    bump(Math.max(0, b - bars + 1), n.v);
    bump(b + 1, -n.v);
  }
  // Each occupied bar of an audio clip contributes to each overlapping
  // window. Count at most two edges per offset, even for a very long take.
  for (const c of audioClips(store)) {
    const first = Math.floor(c.start / bar), stop = Math.ceil((c.start + c.len) / bar);
    const weight = Math.min(2, c.gain ?? 1);
    for (let offset = 0; offset < bars && offset < stop; offset++) {
      bump(Math.max(0, first - offset), weight);
      bump(stop - offset, -weight);
    }
  }
  let best = 0, bestSum = 0, sum = 0;
  for (const b of [...changes.keys()].sort((a, b) => a - b)) {
    if (b > total - bars) break;
    sum += changes.get(b);
    if (sum > bestSum + 1e-9) { bestSum = sum; best = b; }
  }
  return { from: best * bar, to: (best + bars) * bar };
}

/** Isolate one instrument or recording lane without changing the live solo state. */
export function stemCopy(store, only) {
  const copy = store.renderCopy({ solo: only?.id });
  if (only?.lane != null) {
    for (const ch of copy.project.channels) ch.mute = true;
    // Materialize automatic fades before isolating one output of a lane.
    // Muting a crossfade partner first would otherwise change this stem.
    const p = copy.project;
    const layout = automaticLayout(copy);
    if (layout) {
      for (const [clip, effective] of layout.effective) Object.assign(clip, effective);
      delete p.playlist.autoCrossfades;
    }
    for (const c of p.playlist.clips) {
      if (c.type === 'audio' && (c.track !== only.lane || only.mixer != null && clipMixer(p, c) !== only.mixer)) c.mute = true;
    }
  }
  return copy;
}

export async function measure(app, { from, to, only = null, sampleRate = 22050, withSpectrum = false, unlimited = false }) {
  const store = stemCopy(app.store, only);
  const buf = await renderSteps(store, to, { from, signal: app.signal, view: true, limiter: !unlimited, tail: 1, sampleRate });
  const out = levelsOf(buf);
  if (withSpectrum && out.peakDb > -80) {
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const sp = spectrum(L, sampleRate, { right: R, maxFrames: 60 });
    if (sp) {
      const [band] = Object.entries(sp.energyShare).sort((x, y) => y[1] - x[1])[0];
      out.centroidHz = sp.centroidHz;
      out.dominantBand = band;
    }
  }
  return out;
}

// Each source still passes through its own returns and nonlinear master
// chain. Running a few short, independent passes together keeps those
// measurements intact without assuming that the master is a linear sum.
function parallelism(store, { from, to, sampleRate = 22050 }, cores) {
  const limit = Math.min(3, Math.max(1, cores - 1));
  if (limit === 1) return 1;
  // Each context needs an isolated project and note index, as well as
  // output samples. Leave room for the active session and its audio graph.
  const p = store.project;
  let events = p.playlist.clips.length;
  for (const auto of p.automations) events += auto.points.length;
  for (const pat of p.patterns) for (const notes of Object.values(pat.notes)) events += notes.length;
  if (events > 50000) return 1;
  const tempo = new TempoMap(store);
  const bytes = (tempo.timeAt(to) - tempo.timeAt(from) + 2) * sampleRate * 8;
  return Math.max(1, Math.min(limit, Math.floor(24 * 1024 * 1024 / bytes)));
}

export async function measureSources(app, settings, sources, {
  render = measure, onStart, cores = globalThis.navigator?.hardwareConcurrency || 2,
} = {}) {
  const { signal } = app;
  signal?.throwIfAborted();
  if (!sources.length) return [];
  const count = sources.length === 1 ? 1 : Math.min(sources.length, parallelism(app.store, settings, cores));
  const local = new AbortController();
  const abort = () => local.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const context = { ...app, signal: local.signal };
  const rows = [];
  let next = 0, done = 0;
  async function run() {
    while (next < sources.length) {
      local.signal.throwIfAborted();
      const i = next++;
      onStart?.(sources[i], done);
      rows[i] = await render(context, { ...settings, only: sources[i] });
      done++;
    }
  }
  const tasks = Array.from({ length: count }, run);
  try {
    await Promise.all(tasks);
    signal?.throwIfAborted();
    return rows;
  } catch (error) {
    // Do not let a failed or stale measurement keep other graphs alive.
    local.abort(error);
    await Promise.allSettled(tasks);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export { BANDS };
