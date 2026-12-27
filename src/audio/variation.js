import { hashSeed, rng } from '../random.js';

// A stem export can re-render the graph several times. Variation belongs
// to the performance, not to the export pass. Isolating another channel
// or warming a noise / impulse cache must not advance this voice's stream.
const contexts = new WeakMap();

export function selectRenderChannel(ctx, id) {
  let state = contexts.get(ctx);
  if (!state) {
    state = { streams: new Map() };
    contexts.set(ctx, state);
  }
  if (!state.streams.has(id)) state.streams.set(id, rng(hashSeed('voice:' + id)).next);
  state.current = state.streams.get(id);
}

// Live auditions keep their usual variation.
export function voiceRandom(ctx) {
  return contexts.get(ctx)?.current ?? Math.random;
}
