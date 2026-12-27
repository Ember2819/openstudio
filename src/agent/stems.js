// Offline measurement of single channels ("stems") for agents: render a stretch of the song once per channel and
// report how loud, how bright and how much of the mix it is. Shared by render_audio (stems) and auto_mix.
import { renderSteps } from '../audio/render.js';
import { clipMuted, playlistSolo } from '../timeline.js';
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
  const lanes = new Set(audioClips(store).filter((c) => c.start < to && c.start + c.len > from).map((c) => c.track));
  for (const lane of [...lanes].sort((a, b) => a - b)) {
    const { name, mixer } = p.playlist.tracks[lane];
    channels.push({ lane, name, mixer, type: 'audio' });
  }
  return channels;
}

export const stemLabel = (source) => source.lane == null ? { channel: source.id } : { playlistTrack: source.lane };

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
    for (const c of copy.project.playlist.clips) if (c.type === 'audio' && c.track !== only.lane) c.mute = true;
  }
  return copy;
}

export async function measure(app, { from, to, only = null, sampleRate = 22050, withSpectrum = false, unlimited = false }) {
  const store = stemCopy(app.store, only);
  const buf = await renderSteps(store, to, { from, signal: app.signal, tail: 1, sampleRate, configure: unlimited ? (engine) => engine.bypassLimiter() : undefined });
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

export { BANDS };
