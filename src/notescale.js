import { MAX_PITCH, clamp } from './util.js';
import { nearestScalePitch } from './notetools.js';

// Drum keys and slice markers address particular sounds. Snapping their
// input would silently trigger different samples.
export function pitchedChannel(ch) {
  return !!ch && ch.type !== 'drum' && ch.type !== 'pads' && !(ch.type === 'sf' && ch.bank === 128) &&
    !(ch.type === 'sampler' && ch.slices?.length);
}

/** Precompute the map once per key change, outside the MIDI event path. */
export function noteScale(root, intervals) {
  const tones = [], degree = [], nearest = [];
  for (let p = 0; p <= MAX_PITCH; p++) {
    nearest.push(nearestScalePitch(p, root, intervals));
    if (nearest[p] === p) {
      degree[p] = tones.length;
      tones.push(p);
    }
  }
  return { root, intervals, nearest, tones, degree };
}

export function inputPitch(scale, ch, source, pitch) {
  if (!scale || !pitchedChannel(ch)) return pitch;
  const apply = source === 'keyboard' ? scale.typing : (source === 'piano-roll' || source === 'instrument-keys') ? scale.keys :
    typeof source === 'string' && source.startsWith('midi:') && scale.midi;
  return apply ? scale.nearest[pitch] ?? pitch : pitch;
}

/** A fixed stamp always keeps its named intervals. Diatonic stamps stack
 * alternating degrees and take their quality from the clicked scale key. */
export function stampPitches(pitch, scale, intervals = [0], voices = 0) {
  if (scale && voices) {
    const index = scale.degree[scale.nearest[pitch]];
    const result = [];
    for (let i = index; i < scale.tones.length && result.length < voices; i += 2) result.push(scale.tones[i]);
    return result;
  }
  const root = scale?.edit ? scale.nearest[pitch] : pitch;
  return intervals.map((offset) => root + offset).filter((p) => p <= MAX_PITCH);
}

/** Constrain a vertical drag as a group. A fully diatonic selection moves
 * in scale degrees. Chromatic chords retain their intervals, snapping only
 * the grabbed note. A horizontal move always keeps the precise pitches. */
export function pitchDrag(scale, list, start, { low, high }) {
  const key = scale?.edit ? scale : null;
  const degrees = key && list.every((n) => key.degree[n.p] != null);
  if (degrees) {
    const { tones, degree, nearest } = key;
    const min = -degree[low], max = tones.length - 1 - degree[high];
    return {
      delta: (to) => clamp(degree[nearest[to]] - degree[start], min, max),
      pitch: (p, delta) => tones[degree[p] + delta],
    };
  }
  const min = -low, max = MAX_PITCH - high;
  return {
    delta(to) {
      if (!key || start === to) return clamp(to - start, min, max);
      const nearest = key.nearest[to] - start;
      if (nearest >= min && nearest <= max) return nearest;
      // Retreat from the boundary to a pitch the whole group can reach.
      const direction = nearest < min ? 1 : -1;
      for (let d = clamp(nearest, min, max); d <= max && d >= min; d += direction) {
        if (key.degree[start + d] != null) return d;
      }
      return 0;
    },
    pitch: (p, delta) => p + delta,
  };
}
