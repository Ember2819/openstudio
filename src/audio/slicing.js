// Sample slicing (FL's Slicex / Fruity Slicer): find where the hits in a loop start, and turn slices into notes.
// Slices are kept as fractions of the sample (0..1) so they survive resampling and don't depend on the sample rate.

/**
 * Onsets (fractions 0..1) in mono sample data: a frame-energy envelope, its positive change (an energy "flux"), and
 * peaks of that flux above an adaptive threshold. `sensitivity` 0..1 (higher finds more), `minGap` seconds between
 * slices. Always starts with 0.
 */
export function detectOnsets(data, sampleRate, { sensitivity = 0.5, minGap = 0.06, max = 64 } = {}) {
  return findAttacks([data], sampleRate, { sensitivity, minGap, max });
}

/** Measure energy across channels, without cancelling antiphase attacks
 * or missing hits panned hard right. Coordinates follow playback order. */
export function sampleOnsets(buffer, { reverse = false, sensitivity = 0.5, minGap = 0.06, max = 64 } = {}) {
  const channels = Array.from({ length: buffer.numberOfChannels ?? 1 }, (_, i) => buffer.getChannelData(i));
  return findAttacks(channels, buffer.sampleRate, { reverse, sensitivity, minGap, max });
}

function findAttacks(channels, sampleRate, { reverse, sensitivity, minGap, max }) {
  const hop = 128, win = 4 * hop;
  const length = channels[0].length;
  const frames = Math.max(0, Math.floor((length - win) / hop) + 1);
  if (!frames || max <= 1) return [0];
  // The four overlapping blocks are shared between consecutive windows.
  const full = new Float32Array(frames), high = new Float32Array(frames);
  const power = new Float64Array(4), diff = new Float64Array(4);
  const step = reverse ? -1 : 1;
  for (let block = 0; block < frames + 3; block++) {
    let e = 0, d = 0;
    const pos = reverse ? length - 1 - block * hop : block * hop;
    for (const data of channels) {
      let previous = block ? data[pos - step] : 0;
      for (let i = 0, j = pos; i < hop; i++, j += step) {
        const x = data[j];
        const dx = x - previous;
        e += x * x;
        d += dx * dx;
        previous = x;
      }
    }
    power[block % 4] = e;
    diff[block % 4] = d;
    if (block < 3) continue;
    const norm = win * channels.length;
    full[block - 3] = 10 * Math.log10(1e-12 + (power[0] + power[1] + power[2] + power[3]) / norm);
    high[block - 3] = 10 * Math.log10(1e-12 + (diff[0] + diff[1] + diff[2] + diff[3]) / norm);
  }
  let loudest = -Infinity;
  let loudestHigh = -Infinity;
  for (let f = 0; f < frames; f++) { loudest = Math.max(loudest, full[f]); loudestHigh = Math.max(loudestHigh, high[f]); }
  // how much louder (dB) than a moment ago counts as a hit: 9 dB at sensitivity 0 down to 2 dB at 1
  const sens = Math.min(1, Math.max(0, sensitivity));
  const jump = 9 - 7 * sens;
  const back = Math.max(1, Math.round((0.012 * sampleRate) / hop)); // compare with ~12 ms earlier
  const strength = new Float32Array(frames);
  for (let f = back; f < frames; f++) {
    const a = full[f] < loudest - 45 ? 0 : full[f] - Math.max(full[f - back], loudest - 60);
    const b = high[f] < loudestHigh - 45 ? 0 : high[f] - Math.max(high[f - back], loudestHigh - 60);
    strength[f] = Math.max(a, b);
  }
  const gap = Math.max(1, Math.round((minGap * sampleRate) / hop));
  const out = [0];
  let last = -gap;
  for (let f = 1; f < frames - 1; f++) {
    if (strength[f] < jump || strength[f] < strength[f - 1] || strength[f] < strength[f + 1] || f - last < gap) continue;
    const frac = refine(channels, Math.max(0, (f - back) * hop), Math.min(length, f * hop + win), step) / length;
    if (frac - out[out.length - 1] >= (minGap * sampleRate) / length) out.push(frac);
    last = f;
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Where exactly a hit starts inside [from, to): the first 32-sample block whose high-passed energy (first difference)
 * is 4× the most it reached in the blocks just before `from`. The first difference ignores the slow swing of a
 * ringing kick, which would otherwise make short blocks look like onsets.
 */
function refine(channels, from, to, step) {
  const B = 32;
  const energy = (i) => {
    let e = 0;
    for (const data of channels) {
      for (let k = Math.max(1, i); k < i + B && k < data.length; k++) {
        const j = step > 0 ? k : data.length - 1 - k;
        const x = data[j] - data[j - step];
        e += x * x;
      }
    }
    return e / (B * channels.length);
  };
  let before = 1e-12;
  for (let k = 1; k <= 4; k++) before = Math.max(before, energy(Math.max(0, from - k * B)));
  for (let i = from; i < to; i += B) if (energy(i) > before * 4) return i;
  return from;
}

/** Keep every assigned slice playable without permanently transposing the
 * original sample. Clearing an automatic remap restores its old pitch. */
export function assignSlices(ch, slices, root) {
  if (!slices?.length) {
    delete ch.slices;
    ch.rootPitch = root ?? ch.unslicedRoot ?? ch.rootPitch ?? 60;
    delete ch.unslicedRoot;
    return;
  }
  if (slices.length > 128) throw new RangeError('A sampler can map at most 128 slices.');
  if (slices[0] !== 0 || slices.some((v, i) => !Number.isFinite(v) || v >= 1 || (i > 0 && v <= slices[i - 1]))) {
    throw new RangeError('Slice starts must increase from 0 and stay below 1.');
  }
  const preferred = Math.round(root ?? ch.unslicedRoot ?? ch.rootPitch ?? 60);
  if (!Number.isInteger(preferred) || preferred < 0 || preferred > 127) throw new RangeError('Choose a MIDI root between 0 and 127.');
  const low = Math.min(preferred, 128 - slices.length);
  if (low < 0 || (root != null && low !== root)) throw new RangeError('Choose a lower root so every slice fits below MIDI note 128.');
  if (low !== preferred) ch.unslicedRoot = preferred;
  else delete ch.unslicedRoot;
  ch.rootPitch = low;
  ch.slices = slices;
}

/** `n` equal slices. */
export const equalSlices = (n) => Array.from({ length: Math.max(1, n) }, (_, i) => i / Math.max(1, n));

/** Slice `i` as { start, end } fractions (the last one runs to the end of the sample). */
export function sliceBounds(slices, i) {
  return { start: slices[i], end: i + 1 < slices.length ? slices[i + 1] : 1 };
}

/**
 * Notes that play the slices back in order, timed for the song tempo: slice i at its position in the loop, one key
 * per slice from `root` up. `loopSteps` is how many steps the whole sample should span (its length in bars × steps
 * per bar); `velocity` 0..1.
 */
export function slicesToNotes(slices, loopSteps, root = 60, velocity = 0.8) {
  if (root < 0 || root + slices.length > 128) throw new RangeError('Choose a lower root for these slices.');
  const round = (x) => Math.round(x * 1e6) / 1e6;
  return slices.map((s, i) => {
    const { start, end } = sliceBounds(slices, i);
    return { p: root + i, s: round(start * loopSteps), l: Math.max(1e-6, round(round(end * loopSteps) - round(start * loopSteps))), v: velocity };
  });
}

/** How many bars a loop most likely spans at a tempo (1, 2, 4, 8 …, the closest power of two). */
export function guessBars(seconds, bpm, beatsPerBar = 4) {
  const bars = (seconds * bpm) / 60 / beatsPerBar;
  if (bars <= 0) return 1;
  return Math.max(1, 2 ** Math.round(Math.log2(bars)));
}
