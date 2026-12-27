// Waveform-similarity overlap-add (WSOLA). Consecutive grains share one
// source position across channels. Each output interval crossfades the tail
// of one grain into the head of the next, with complementary weights.

// Detect sudden attacks relative to the local level. A detected hit is a
// time anchor: never search across it or copy it into a neighbouring grain.
function* attacks(channels, rate, start, end) {
  const block = Math.max(1, Math.round(0.002 * rate));
  let floor = 0, slope = 0, last = start;
  for (let pos = start; pos < end; pos += block) {
    const limit = Math.min(pos + block, end);
    let peak = 0, jump = 0;
    for (const data of channels) {
      let prev = data[pos - 1] || 0;
      for (let j = pos; j < limit; j++) {
        const x = data[j];
        peak = Math.max(peak, Math.abs(x));
        jump = Math.max(jump, Math.abs(x - prev));
        prev = x;
      }
    }
    if (pos - last >= rate * 0.016 && peak > 1e-6 &&
        (peak > floor * 2.8 || jump > slope * 4 && peak > floor * 0.35)) {
      const level = Math.max(peak * 0.12, floor * 1.4);
      const diff = Math.max(jump * 0.12, slope * 2);
      let onset = limit;
      for (const data of channels) {
        for (let j = pos; j < onset; j++) {
          if (Math.abs(data[j]) > level || Math.abs(data[j] - data[j - 1]) > diff) { onset = j; break; }
        }
      }
      if (onset < limit) { last = onset; yield onset; }
    }
    floor = Math.max(floor * 0.9, peak);
    slope = Math.max(slope * 0.9, jump);
  }
}

function closest(channels, prev, nominal, length, min, max, tolerance, step) {
  const center = Math.min(max, Math.max(min, nominal));
  const lo = Math.max(min, center - tolerance), hi = Math.min(max, center + tolerance);
  if (lo === hi) return lo;
  // Downmixing can erase a wide stereo signal. Match using the strongest
  // channel of the overlap, then move every channel by the same amount.
  const stride = Math.max(1, Math.floor(length / 144));
  let power = 1e-16, data;
  for (const src of channels) {
    let energy = 0;
    for (let j = prev; j < prev + length; j += stride) energy += src[j] * src[j];
    if (energy > power) { power = energy; data = src; }
  }
  if (!data) return center;
  let best = -Infinity, chosen = center;
  function search(a, b, increment) {
    for (let k = a; k <= b; k += increment) {
      let dot = 0, energy = 0;
      for (let i = 0; i < length; i += stride) {
        const x = data[k + i];
        dot += data[prev + i] * x;
        energy += x * x;
      }
      // Normalize by both energies so louder candidates don't win by
      // default. Prefer nearby matches when the correlation is similar.
      const err = (k - center) / tolerance;
      const score = 2 * dot / (power + energy) - 0.035 * err * err;
      if (score > best) { best = score; chosen = k; }
    }
  }
  search(lo, hi, step);
  if (step > 1) search(Math.max(lo, chosen - step + 1), Math.min(hi, chosen + step - 1), 1);
  return chosen;
}

// Map both ways so the attack boundaries and the intervening grains
// follow exactly the same tempo landmarks. Anchors are in seconds.
export function positionMap(speed, warp, sampleRate) {
  if (!warp) return { source: (n) => n * speed, output: (n) => n / speed };
  const { anchors } = warp;
  function at(time, key) {
    let lo = 0, hi = anchors.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1;
      if (anchors[mid][key] <= time) lo = mid; else hi = mid;
    }
    return anchors[lo];
  }
  return {
    source(n) {
      const time = n / sampleRate, a = at(time, 'time');
      return (a.source + (time - a.time) * a.rate) * sampleRate;
    },
    output(n) {
      const src = n / sampleRate, a = at(src, 'source');
      return (a.time + (src - a.source) / a.rate) * sampleRate;
    },
  };
}

export function wsola(channels, speed, warp = null, sampleRate = 44100) {
  const n = channels[0]?.length;
  if (!n || channels.some((c) => c.length !== n) || !Number.isFinite(speed) || speed <= 0 ||
      !Number.isFinite(sampleRate) || sampleRate < 1) throw new RangeError('Choose equal non-empty channels and a positive playback rate.');
  const outLen = Math.max(1, Math.round(warp ? warp.duration * sampleRate : n / speed));
  if (!warp && speed === 1) return channels.map((c) => c.slice());
  const out = channels.map(() => new Float32Array(outLen));
  const positions = positionMap(speed, warp, sampleRate);
  const hop = Math.max(1, Math.round(0.022 * sampleRate));
  const tolerance = Math.max(1, Math.round(0.011 * sampleRate));
  const step = Math.max(1, Math.round(sampleRate / 11025));
  const start = Math.max(0, Math.min(n - 1, Math.round(positions.source(0))));
  const end = warp ? Math.min(n, Math.max(start + 1, Math.round(positions.source(outLen)))) : n;
  const weights = new Float32Array(hop + 1);

  function region(first, last, from, to) {
    const size = last - first, frames = to - from;
    if (size < 1 || frames < 1) return;
    if (size < 4 || frames < 3) {
      for (let c = 0; c < channels.length; c++) for (let i = 0; i < frames; i++) {
        out[c][from + i] = channels[c][first + Math.round(i * (size - 1) / Math.max(1, frames - 1))];
      }
      return;
    }
    const count = Math.ceil(frames / Math.min(hop, Math.floor(size / 3)));
    const boundary = (i) => from + Math.round(i * frames / count);
    let prev = first;
    for (let k = 0; k < count; k++) {
      const a = boundary(k), b = boundary(k + 1);
      const length = b - a;
      const initial = k === 0, final = k === count - 1;
      // Leave a few milliseconds at the leading edge completely intact.
      // The first sample gets unit gain even for a very short recording.
      const protect = Math.min(Math.floor(length / 3), Math.round(0.005 * sampleRate));
      const next = final ? last - length : closest(channels, prev,
        Math.round(positions.source(b)) - length, length,
        first + protect, last - (boundary(k + 2) - a), tolerance, step);
      const begin = initial ? protect : 0;
      const stop = Math.max(begin + 1, length - (final ? Math.max(1, protect) : 0));
      for (let i = 0; i < length; i++) {
        weights[i] = i <= begin ? 0 : i >= stop ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * (i - begin) / (stop - begin));
      }
      for (let c = 0; c < channels.length; c++) {
        const src = channels[c], dst = out[c];
        for (let i = 0; i < length; i++) {
          const u = src[prev + i];
          dst[a + i] = u + weights[i] * (src[next + i] - u);
        }
      }
      prev = next + length;
    }
  }

  let first = start, from = 0;
  for (const hit of attacks(channels, sampleRate, start, end)) {
    const point = Math.round(positions.output(hit));
    if (point <= from || point >= outLen) continue;
    region(first, hit, from, point);
    first = hit;
    from = point;
  }
  region(first, end, from, outLen);
  return out;
}

/** The tempo a loop was most likely made at: `seconds` long, a whole number of bars, closest to `near` BPM. */
export function guessLoopBpm(seconds, beatsPerBar = 4, near = 120) {
  let best = near;
  let bestErr = Infinity;
  for (const bars of [1, 2, 4, 8, 16, 0.5]) {
    const bpm = (bars * beatsPerBar * 60) / seconds;
    if (bpm < 50 || bpm > 220) continue;
    const err = Math.abs(Math.log(bpm / near));
    if (err < bestErr) { bestErr = err; best = bpm; }
  }
  return Math.round(best * 100) / 100;
}
