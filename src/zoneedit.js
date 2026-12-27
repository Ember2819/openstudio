import { clamp, noteNumber } from './util.js';

export const lowVelocity = (z) => Math.round((z.vlo ?? 0) * 127);
export const highVelocity = (z) => Math.round((z.vhi ?? 1) * 127);

export function keyInput(text) {
  const s = text.trim();
  const value = /^\d+$/.test(s) ? Number(s) : noteNumber(s);
  return Number.isInteger(value) && value >= 0 && value <= 127 ? value : null;
}

/** Only hit visible zones. The engine's nearest-neighbour fallback belongs to playback. */
export function atZone(zones, key, velocity, current = -1, cycle = false) {
  const hits = [];
  zones.forEach((z, i) => {
    if (key >= z.lo && key <= z.hi && velocity >= lowVelocity(z) && velocity <= highVelocity(z)) hits.push(i);
  });
  const selected = hits.indexOf(current);
  if (selected === -1) return hits.at(-1) ?? -1;
  return cycle ? hits[(selected + 1) % hits.length] : current;
}

/** Drag in whole MIDI bins, preserving unrelated parameters and sub-bin velocity limits. */
export function dragZone(z, handle, dx, dy) {
  const next = { ...z };
  if (handle === 'move') {
    const x = clamp(dx, -z.lo, 127 - z.hi);
    next.lo += x;
    next.hi += x;
    if (dy) {
      const lo = z.vlo ?? 0, hi = z.vhi ?? 1;
      const y = clamp(dy / 127, -lo, 1 - hi);
      if (y) {
        next.vlo = Math.max(0, lo + y);
        next.vhi = Math.min(1, hi + y);
      }
    }
  } else {
    if (handle.includes('w')) next.lo = clamp(z.lo + dx, 0, z.hi);
    if (handle.includes('e')) next.hi = clamp(z.hi + dx, z.lo, 127);
    if (dy && handle.includes('s')) next.vlo = clamp((lowVelocity(z) + dy) / 127, 0, z.vhi ?? 1);
    if (dy && handle.includes('n')) next.vhi = clamp((highVelocity(z) + dy) / 127, z.vlo ?? 0, 1);
  }
  return next;
}

export function sameKeys(a, b) {
  return a.root === b.root && a.lo === b.lo && a.hi === b.hi;
}

/** Divide one stack in row order, without gaps or overlaps for any MIDI strike. */
export function splitVelocity(zones, index) {
  const match = (z) => sameKeys(z, zones[index]);
  const count = zones.filter(match).length;
  if (count < 2 || count > 128) return zones;
  let i = 0;
  return zones.map((z) => {
    if (!match(z)) return z;
    const lo = Math.round(i * 128 / count);
    const hi = Math.round(++i * 128 / count) - 1;
    return { ...z, vlo: lo / 127, vhi: hi / 127 };
  });
}
