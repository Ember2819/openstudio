import { sampleMapping } from './zonemetadata.js';

// Sampler multi-sample zones: several samples on one channel, each covering a key range (and optionally a velocity
// range) and played relative to its own root key — how sampled pianos, strings and drum kits are built
// (FL Studio's DirectWave / FPC). A zone is { sampleId, root, lo, hi, vlo?, vhi? } with keys as MIDI numbers.

const NOTE = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/**
 * The note named in a sample's file name ("Piano_C#4.wav", "Strings Db3 mf.wav", "bass-a1"), or null. Sample
 * libraries name notes the scientific way (C4 = middle C = MIDI 60), unlike FL Studio's own C5.
 * Returns { pc, midi } — `midi` is the scientific reading; `pc` the pitch class for when the octave is doubtful.
 */
export function noteFromName(name) {
  const base = String(name).replace(/\.[^.]+$/, '');
  // a note letter, an optional sharp / flat, an octave; not inside a longer word ("Bass2" is not B-flat 2... but "A2" is)
  const re = /(?:^|[^a-z])([a-g])(#|♯|b|♭|s)?(-?\d)(?![\d])/gi;
  let m;
  let last = null;
  while ((m = re.exec(base))) last = m; // the last match: "Grand Piano C4" → C4, not the "d" of Grand
  if (!last) return null;
  const acc = last[2] ? (/^(#|♯|s)$/i.test(last[2]) ? 1 : -1) : 0;
  const pc = (NOTE[last[1].toLowerCase()] + acc + 12) % 12;
  const oct = Number(last[3]);
  const midi = (oct + 1) * 12 + NOTE[last[1].toLowerCase()] + acc;
  return { pc, midi: midi >= 0 && midi <= 127 ? midi : null };
}

// Pick a sustained 100 ms window. Use the lower AC power of its two halves
// so a large DC offset or a single edge cannot hide a quieter pitched sound.
// Keep the analysis bounded even for long high-resolution recordings.
function pitchWindow(channels, rate) {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const stride = Math.max(1, Math.ceil(rate / 36000));
  const sampleRate = rate / stride;
  let best = 1e-9;
  let found = null;
  for (const data of channels) {
    const len = Math.floor(Math.min(data.length, rate) / stride);
    const half = Math.min(Math.floor(sampleRate * 0.05), Math.floor(len / 2));
    if (half < 256) continue;
    let mono = data;
    if (stride > 1) {
      mono = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let k = i * stride; k < (i + 1) * stride; k++) sum += data[k];
        mono[i] = sum / stride;
      }
    }
    let prev = 0, prevMean = 0;
    for (let at = 0; at + half <= len; at += half) {
      let sum = 0, power = 0;
      for (let i = at; i < at + half; i++) {
        sum += mono[i];
        power += mono[i] ** 2;
      }
      const mean = sum / half;
      const energy = power / half - mean ** 2;
      const lower = Math.min(energy, prev);
      const score = lower > 0 ? lower ** 2 / Math.max(energy, prev) : 0;
      if (score > best) {
        best = score;
        found = { mono, sampleRate, at: at - half, win: half * 2, dc: (mean + prevMean) / 2 };
      }
      prev = energy;
      prevMean = mean;
    }
  }
  return found;
}

/** Fundamental in fractional MIDI notes, or null without a strong autocorrelation peak. */
export function detectPitch(mono, sampleRate) {
  return fundamental(pitchWindow([mono], sampleRate));
}

function fundamental(segment) {
  if (!segment) return null;
  const { mono, sampleRate, at, win, dc } = segment;
  const samples = new Float32Array(win);
  for (let i = 0; i < win; i++) samples[i] = mono[at + i] - dc;
  const minLag = Math.max(3, Math.floor(sampleRate / 4200));
  const maxLag = Math.min(Math.floor(sampleRate / 27), Math.floor(win / 2));
  const n = win - maxLag - 1;
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += samples[i] ** 2;
  const corr = new Float32Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0, e = 0;
    for (let i = 0; i < n; i++) {
      const v = samples[i + lag];
      s += samples[i] * v;
      e += v ** 2;
    }
    corr[lag] = s / Math.sqrt(r0 * e + 1e-16);
  }
  // Compare *interpolated* peaks: high pitches on low-rate recordings may
  // land halfway between lags even when the second period is an exact hit.
  const peaks = [];
  let top = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const a = corr[lag - 1], b = corr[lag], c = corr[lag + 1];
    if (b < 0.6 || b < a || b < c) continue;
    const d = a - 2 * b + c;
    if (d >= 0) continue;
    const delta = (0.5 * (a - c)) / d;
    const strength = b + delta * (c - a) * 0.25;
    top = Math.max(top, strength);
    peaks.push({ strength, period: lag + delta });
  }
  if (top < 0.8) return null;
  const peak = peaks.find((p) => p.strength >= top * 0.93);
  return 69 + 12 * Math.log2(sampleRate / (peak.period * 440));
}

/**
 * The root key of a sample: the file name's note, with its octave checked against the detected pitch (libraries
 * disagree about octave numbers); otherwise the detected pitch; otherwise `fallback`.
 */
export function guessRoot(name, mono, sampleRate, fallback = 60) {
  return inferredRoot(name, mono ? detectPitch(mono, sampleRate) : null, fallback);
}

/** Analyse the strongest channel. Summing to mono can silence out-of-phase stereo recordings. */
export function guessBufferRoot(name, buffer, fallback = 60) {
  const channels = buffer?.getChannelData
    ? Array.from({ length: buffer.numberOfChannels ?? 1 }, (_, c) => buffer.getChannelData(c)) : [];
  return inferredRoot(name, fundamental(pitchWindow(channels, buffer?.sampleRate)), fallback);
}

/** Share one analysis per sample in a batch and let the transport run between large groups. */
export function zoneReader({ metadata = true } = {}) {
  const roots = new Map();
  let start = performance.now();
  return async (sample, load, root) => {
    if (performance.now() - start > 24) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      start = performance.now();
    }
    const { name, zone } = sampleMapping(sample, metadata);
    if (root != null) return { ...zone, root };
    if (zone.root != null) return zone;
    if (!roots.has(sample)) roots.set(sample, guessBufferRoot(name, sample.buffer ?? await load()));
    return { ...zone, root: roots.get(sample) };
  };
}

function inferredRoot(name, heard, fallback) {
  const named = noteFromName(name);
  if (named && heard != null) {
    // the octave of the named pitch class closest to what was heard
    const k = Math.round((heard - named.pc) / 12);
    return Math.max(0, Math.min(127, named.pc + 12 * k));
  }
  if (named?.midi != null) return named.midi;
  if (heard != null) return Math.max(0, Math.min(127, Math.round(heard)));
  return fallback;
}

/**
 * Give zones key ranges from their roots: each zone reaches halfway to its neighbours, the lowest down to key 0 and
 * the highest up to 127. Zones that share a root (velocity layers) share the range. Returns new zone objects.
 */
function defaultRanges(zones) {
  const roots = [...new Set(zones.map((z) => z.root))].sort((a, b) => a - b);
  return new Map(roots.map((r, i) => [r, {
    lo: i === 0 ? 0 : Math.floor((roots[i - 1] + r) / 2) + 1,
    hi: i === roots.length - 1 ? 127 : Math.floor((r + roots[i + 1]) / 2),
  }]));
}

const byRoot = (a, b) => a.root - b.root || (a.vlo ?? 0) - (b.vlo ?? 0);

/** Explicitly re-map all keys from the roots. */
export function spreadZones(zones) {
  const ranges = defaultRanges(zones);
  return zones.map((z) => ({ ...z, ...ranges.get(z.root) })).sort(byRoot);
}

/** Fill missing endpoints without reordering (the agent matches entries by index). */
export function fillZoneRanges(zones) {
  const ranges = defaultRanges(zones);
  return zones.map((z) => ({ ...ranges.get(z.root), ...z }));
}

/** Adding more files can split the old auto-map, but keep hand-edited ranges. */
export function appendZones(existing, added) {
  const old = defaultRanges(existing);
  const previous = existing.map(({ lo, hi, ...z }) => {
    const defaults = old.get(z.root);
    return lo === defaults.lo && hi === defaults.hi ? z : { ...z, lo, hi };
  });
  return fillZoneRanges([...previous, ...added]).sort(byRoot);
}

/**
 * The zones that sound for a key at a velocity (0..1): every zone whose key and velocity ranges contain it (so zones
 * can layer). A key outside every zone plays the zone with the nearest root, so nothing goes silent.
 */
export function pickZones(zones, key, vel = 0.8) {
  if (!zones?.length) return [];
  const k = Math.round(key);
  const inVel = (z) => vel >= (z.vlo ?? 0) - 1e-9 && vel <= (z.vhi ?? 1) + 1e-9;
  const hits = zones.filter((z) => k >= z.lo && k <= z.hi && inVel(z));
  if (hits.length) return hits;
  const byKey = zones.filter((z) => k >= z.lo && k <= z.hi);
  const pool = byKey.length ? byKey : zones;
  const distance = (z) => Math.max(0, (z.vlo ?? 0) - vel, vel - (z.vhi ?? 1));
  let best = pool[0];
  for (const z of pool) {
    const root = Math.abs(z.root - k) - Math.abs(best.root - k);
    const velocity = distance(z) - distance(best);
    if ((byKey.length ? velocity || root : root || velocity) < 0) best = z;
  }
  return [best];
}

/** Is this a usable zone list? (Used when loading projects.) */
export const validZones = (zones) => Array.isArray(zones) && zones.length > 0 && zones.every((z) => z
  && Number.isFinite(z.sampleId) && [z.root, z.lo, z.hi].every((x) => Number.isInteger(x) && x >= 0 && x <= 127) && z.lo <= z.hi
  && (z.vlo === undefined || (Number.isFinite(z.vlo) && z.vlo >= 0 && z.vlo <= 1))
  && (z.vlo ?? 0) <= (z.vhi ?? 1)
  && (z.vhi === undefined || (Number.isFinite(z.vhi) && z.vhi >= 0 && z.vhi <= 1)));
