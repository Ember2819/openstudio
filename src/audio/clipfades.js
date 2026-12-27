// A partial fade keeps the portion of its original curve in [0, 1]. In both
// directions 0 is the outside (quiet) edge and 1 faces the clip's interior.
export const FADE_KEYS = ['fadeIn', 'fadeOut'];
export const FADE_CURVES = ['linear', 'smooth', 'equalPower'];
const FULL = [0, 1];

export function clearFade(clip, key) {
  delete clip[key];
  delete clip[key + 'Range'];
  delete clip[key + 'Curve'];
  delete clip[key + 'Tension'];
}

export function setFade(clip, key, length, curve = clip[key + 'Curve'], tension = clip[key + 'Tension']) {
  clearFade(clip, key);
  if (!(length > 0)) return;
  clip[key] = Math.min(clip.len, length);
  if (curve && curve !== 'linear') clip[key + 'Curve'] = curve;
  if (tension) clip[key + 'Tension'] = tension;
}

/** A crossfade spans exactly the shared time between an outgoing and an incoming recording. */
export function crossfadePair(a, b, endAt = (c) => c.start + c.len) {
  if (a?.type !== 'audio' || b?.type !== 'audio') return null;
  const [left, right] = a.start < b.start ? [a, b] : [b, a];
  const end = endAt(left);
  const overlap = end - right.start;
  return left.start < right.start && overlap > 1e-6 && end < endAt(right) ? { left, right, overlap } : null;
}

export function crossfade(pair, curve = 'equalPower', tension = 0) {
  // The second side runs backwards. Negating its tension keeps the bend
  // complementary for both constant-level and equal-power transitions.
  setFade(pair.left, 'fadeOut', pair.overlap, curve, -tension);
  setFade(pair.right, 'fadeIn', pair.overlap, curve, tension);
}

export function writePhase(clip, key, a, b) {
  if (a === 0 && b === 1) delete clip[key + 'Range'];
  else clip[key + 'Range'] = [a, b];
}

export function splitFades(left, right, map) {
  const from = left.start, cut = right.start, end = right.start + right.len;
  const elapsed = (a, b) => map.timeAt(b) - map.timeAt(a);
  function split(key, outer, inner, edge, limit) {
    if (!(outer[key] > outer.len)) {
      clearFade(inner, key);
      return;
    }
    const [min, max] = outer[key + 'Range'] ?? FULL;
    const fraction = Math.min(1, Math.max(0, elapsed(edge, cut) / elapsed(edge, limit)));
    const mid = min + (max - min) * fraction;
    inner[key] = Math.min(inner.len, outer[key] - outer.len);
    outer[key] = outer.len;
    writePhase(outer, key, min, mid);
    writePhase(inner, key, mid, max);
  }
  split('fadeIn', left, right, from, from + left.fadeIn);
  split('fadeOut', right, left, end, end - right.fadeOut);
}

const near = (a, b) => Math.abs(a - b) <= 1e-6;

function joinFade(out, key, outer, inner) {
  const [a, b] = outer[key + 'Range'] ?? FULL;
  const [c, d] = inner[key + 'Range'] ?? FULL;
  if (inner[key] > 0) {
    if (!near(outer[key], outer.len) || !near(b, c) ||
      outer[key + 'Curve'] !== inner[key + 'Curve'] || outer[key + 'Tension'] !== inner[key + 'Tension']) return false;
    setFade(out, key, outer[key] + inner[key], outer[key + 'Curve'], outer[key + 'Tension']);
    writePhase(out, key, a, d);
  } else if (outer[key] > 0) {
    if (b !== 1) return false;
    setFade(out, key, outer[key], outer[key + 'Curve'], outer[key + 'Tension']);
    writePhase(out, key, a, b);
  } else clearFade(out, key);
  return true;
}

/** Slicing without moving either piece should be a sample-identical edit.
 * A second buffer source would quantize its fractional start independently,
 * apply another click guard and restart the stretch algorithm at the cut. */
function join(left, right) {
  if (!near(left.start + left.len, right.start) ||
      !near((left.offset ?? 0) + left.len, right.offset ?? 0) ||
      left.mixer !== right.mixer || (left.pan ?? 0) !== (right.pan ?? 0) ||
      (left.gain ?? 1) !== (right.gain ?? 1) || !!left.reverse !== !!right.reverse ||
      (left.pitch ?? 0) !== (right.pitch ?? 0) || left.stretch?.mode !== right.stretch?.mode ||
      left.stretch?.bpm !== right.stretch?.bpm) return null;
  const out = { ...left, len: left.len + right.len };
  return joinFade(out, 'fadeIn', left, right) && joinFade(out, 'fadeOut', right, left) ? out : null;
}

/** Playback-only replacements keyed by original clip. Null means the preceding
 * source already plays this segment. Each piece stays editable and exportable. */
export function audioJoins(clips, only, effective) {
  const eligible = clips.filter((c) => c.type === 'audio' && !c.mute && (!only || only.has(c.id)));
  const joins = new Map(effective);
  if (eligible.length < 2) return joins;
  const tails = new Map();
  const bin = (t) => Math.round(t * 1e6);
  for (const c of eligible.sort((a, b) => a.start - b.start)) {
    // Two overlapping instances of the same take can be sliced at the
    // same song time. Match both the timeline and the source position.
    const offset = c.offset || 0;
    const key = (t, s) => c.track + '/' + c.sampleId + '/' + t + '/' + s;
    let first = c, run = effective?.get(c) ?? c;
    search: for (const delta of [0, -1, 1]) for (const shift of [0, -1, 1]) {
      const bucket = tails.get(key(bin(c.start) + delta, bin(offset) + shift));
      if (!bucket?.length) continue;
      const previous = bucket.at(-1);
      const combined = join(previous.run, run);
      if (!combined) continue;
      bucket.pop();
      first = previous.first;
      run = combined;
      joins.set(first, run);
      joins.set(c, null);
      break search;
    }
    const end = key(bin(c.start + c.len), bin(offset + c.len));
    if (!tails.has(end)) tails.set(end, []);
    tails.get(end).push({ first, run });
  }
  return joins;
}
