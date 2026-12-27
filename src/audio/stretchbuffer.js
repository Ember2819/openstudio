import { wsola } from './stretch.js';

// A project can have many alternate takes and fine pitch edits. Bound the
// lifetime of rendered audio by bytes across the whole studio, not per take.
const LIMIT = 96 * 1024 * 1024;
const identities = new WeakMap();
const cache = new Map();
let nextId = 0, bytes = 0;

function remember(key, buffer) {
  const weight = buffer.numberOfChannels * buffer.length * 4;
  if (weight > LIMIT) return;
  while (bytes + weight > LIMIT) {
    const [old, entry] = cache.entries().next().value;
    bytes -= entry.weight;
    cache.delete(old);
  }
  bytes += weight;
  cache.set(key, { buffer, weight });
}

/** Use the source interval before doing any overlap search. Adjacent sounds
 * outside the trim must never bleed into an attack, including in reverse. */
export function stretchBuffer(source, speed, warp, { from = 0, to = source.duration, reverse = false } = {}) {
  const { sampleRate, numberOfChannels, length } = source;
  const a = Math.min(length - 1, Math.max(0, Math.round(from * sampleRate)));
  const b = Math.min(length, Math.max(a + 1, Math.round(to * sampleRate)));
  if (!identities.has(source)) identities.set(source, ++nextId);
  const key = [identities.get(source), a, b, +reverse, speed, warp ? JSON.stringify(warp) : ''].join('/');
  const entry = cache.get(key);
  if (entry) {
    cache.delete(key);
    cache.set(key, entry);
    return entry.buffer;
  }
  const channels = Array.from({ length: numberOfChannels }, (_, c) => {
    const pcm = source.getChannelData(c);
    return reverse ? pcm.slice(length - b, length - a).reverse() : pcm.subarray(a, b);
  });
  const out = wsola(channels, speed, warp, sampleRate);
  const buffer = new AudioBuffer({ numberOfChannels, length: out[0].length, sampleRate });
  out.forEach((data, c) => buffer.copyToChannel(data, c));
  remember(key, buffer);
  return buffer;
}
