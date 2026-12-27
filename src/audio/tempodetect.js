import { sourceRange } from './cliprange.js';
import { sampleOnsets } from './slicing.js';

// Keep enough audio for slow patterns and odd-length loops without
// allocating a second copy of an entire song.
const MAX_SECONDS = 90;
const CHUNK_SECONDS = 8;
const MIN_BPM = 40, MAX_BPM = 240;
const MAX_LAG = 4 * 60000 / MIN_BPM + 80;

async function attacks(buffer, first, last, signal) {
  const rate = buffer.sampleRate;
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
  const result = [];
  const margin = Math.max(640, Math.ceil(rate * 0.12));
  for (let pos = first; pos < last; pos += CHUNK_SECONDS * rate) {
    signal?.throwIfAborted();
    const next = Math.min(last, pos + CHUNK_SECONDS * rate);
    // Overlap the detection windows. Padding catches an attack on the
    // very first frame without treating leading silence as a beat.
    const data = channels.map((ch) => {
      const samples = new Float32Array(next - pos + 2 * margin);
      const lo = Math.max(first, pos - margin);
      samples.set(ch.subarray(lo, Math.min(last, next + margin)), lo - pos + margin);
      return samples;
    });
    const chunk = { sampleRate: rate, numberOfChannels: data.length, getChannelData: (i) => data[i] };
    const hits = sampleOnsets(chunk, { max: 256, minGap: 0.065, sensitivity: 0.72 });
    for (const frac of hits) {
      const frame = pos - margin + Math.round(frac * data[0].length);
      if (frame < pos - 32 || frame >= next || frame - (result.at(-1)?.frame ?? -Infinity) < 0.05 * rate) continue;
      let power = 0;
      const end = Math.min(last, frame + Math.ceil(0.045 * rate));
      const start = Math.max(first, frame);
      for (const ch of channels) for (let j = start; j < end; j++) power += ch[j] * ch[j];
      if (power > 1e-10) result.push({ frame, weight: Math.sqrt(power / (end - start)) });
    }
    if (next < last) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return result;
}

// Compare inter-attack distances with one to four beats. Multiplying
// weights avoids letting a quiet stream of hats outweigh the strong pulse.
// Short and long patterns use the same normalized evidence scale.
function candidates(hits, rate, near) {
  if (hits.length < 3) return [];
  const bins = new Float64Array(MAX_LAG + 1);
  let total = 0;
  for (let i = 0; i < hits.length; i++) {
    const from = hits[i];
    total += from.weight ** 2;
    for (let j = i + 1; j < hits.length; j++) {
      const delay = (hits[j].frame - from.frame) * 1000 / rate;
      if (delay >= MAX_LAG) break;
      const k = Math.floor(delay);
      const weight = from.weight * hits[j].weight;
      bins[k] += weight * (k + 1 - delay);
      bins[k + 1] += weight * (delay - k);
    }
  }
  const scores = [];
  for (let tick = MIN_BPM * 10; tick <= MAX_BPM * 10; tick++) {
    const bpm = tick / 10;
    const period = 60000 / bpm;
    let strength = 0, error = 0, mass = 0;
    for (let n = 1; n <= 4; n++) {
      const target = period * n;
      const radius = 16 + Math.min(32, period * 0.03) + 5 * n;
      for (let i = Math.ceil(target - radius); i <= target + radius; i++) {
        if (!bins[i]) continue;
        const distance = i - target;
        const weight = bins[i] * (1 - (distance / radius) ** 2) ** 2;
        strength += weight / n;
        error += distance * weight * n;
        mass += weight * n * n;
      }
    }
    strength /= total * (1 + 1 / 2 + 1 / 3 + 1 / 4);
    if (strength < 0.26) continue;
    // Use project tempo to break close half/double-time ambiguities.
    const rank = strength / (1 + 0.14 * Math.log2(bpm / near) ** 2);
    const refined = 60000 / (period + error / mass);
    scores.push({ rank, bpm: +Math.max(MIN_BPM, Math.min(MAX_BPM, refined)).toFixed(2), strength: +strength.toFixed(3) });
  }
  scores.sort((a, b) => b.rank - a.rank);
  const out = [];
  for (const { bpm, strength, rank } of scores) {
    if (out.length === 3 || rank < 0.48 * scores[0].rank) break;
    if (out.every((other) => Math.abs(other.bpm / bpm - 1) > 0.045)) out.push({ bpm, strength });
  }
  return out;
}

// Detection uses the real source frames, including trims on reversed
// clips. Fitting uses the full displayed span, including deliberate padding.
export function tempoRegion(clip, map, buffer) {
  const { from, to } = sourceRange(clip, map);
  const length = buffer.duration;
  const lo = Math.max(0, clip.reverse ? length - to : from);
  const hi = Math.min(length, clip.reverse ? length - from : to);
  if (!(hi > lo)) throw new RangeError('The selected clip is outside its recording.');
  return { from: lo, to: hi, seconds: to - from };
}

/** Analyze a region of a decoded sample in source seconds. A missing pulse
 * is a useful result. Do not invent a tempo from the length of the file. */
export async function detectTempo(buffer, { from = 0, to = buffer.duration, near = 120, signal } = {}) {
  signal?.throwIfAborted();
  const rate = buffer.sampleRate;
  const first = Math.round(from * rate);
  const end = Math.round(to * rate);
  if (!Number.isInteger(first) || !Number.isInteger(end) || first < 0 || end > buffer.length || first >= end) {
    throw new RangeError('Choose a range inside the source audio.');
  }
  const last = Math.min(end, first + MAX_SECONDS * rate);
  const hits = await attacks(buffer, first, last, signal);
  signal?.throwIfAborted();
  const choices = candidates(hits, rate, near);
  return {
    bpm: choices[0]?.bpm ?? null, candidates: choices, onsets: hits.length,
    from: first / rate, to: last / rate, truncated: last < end,
  };
}

/** Tap once per quarter note. Discard a double click, a long pause and
 * isolated missed beats. Recent taps take over when the pulse changes. */
export class TempoTap {
  constructor() { this.reset(); }

  reset() {
    this.previous = null;
    this.intervals = [];
  }

  tap(time) {
    if (this.previous != null) {
      const ms = time - this.previous;
      if (ms < 100) return this.bpm;
      if (ms > 6500 || (this.bpm && ms > 2.5 * 60000 / this.bpm)) this.reset();
      else {
        this.intervals.push(ms);
        if (this.intervals.length > 12) this.intervals.shift();
      }
    }
    this.previous = time;
    return this.bpm;
  }

  get bpm() {
    const all = this.intervals;
    if (!all.length) return null;
    const ordered = [...all].sort((a, b) => a - b);
    const middle = ordered[Math.floor((ordered.length - 1) / 2)];
    const good = all.filter((ms) => Math.abs(ms / middle - 1) < 0.25);
    return +(60000 * good.length / good.reduce((a, b) => a + b)).toFixed(3);
  }
}
