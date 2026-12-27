/** Small seeded PRNG (mulberry32): the same seed always writes the same music. */
export function rng(seed = 1) {
  let a = (seed >>> 0) || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    chance: (p) => next() < p,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    /** pick by weight: [[item, weight], ...] */
    weighted(pairs) {
      const total = pairs.reduce((s, [, w]) => s + w, 0);
      let x = next() * total;
      for (const [item, w] of pairs) { x -= w; if (x <= 0) return item; }
      return pairs[pairs.length - 1][0];
    },
    /** roughly normal, mean 0, spread ~1 */
    gauss: () => (next() + next() + next() + next() - 2) * 1.2,
  };
  return r;
}

/** Hash text (e.g. a section name) to a seed offset so related patterns differ in a stable way. */
export function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
