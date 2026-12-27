import { positionMap, wsola } from './stretch.js';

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

// Cut the time map at exact output-frame boundaries. Always derive a
// block from its absolute position, including after seeking or looping.
function localWarp(warp, t0, t1, source) {
  if (!warp) return null;
  const points = warp.anchors;
  let lo = 0, hi = points.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].time <= t0) lo = mid; else hi = mid;
  }
  const anchors = [{ time: 0, source: 0, rate: points[lo].rate }];
  for (let j = lo + 1; j < points.length && points[j].time < t1; j++) {
    const p = points[j];
    anchors.push({ time: p.time - t0, source: p.source - source, rate: p.rate });
  }
  return { duration: t1 - t0, anchors };
}

/** A seekable stream of bounded, independently cached blocks. Restrict
 * overlap searches to the actual trim, including when reading backwards. */
export function stretchBuffer(source, speed, warp, { from = 0, to = source.duration, reverse = false } = {}) {
  const { sampleRate, numberOfChannels, length } = source;
  const a = Math.min(length - 1, Math.max(0, Math.round(from * sampleRate)));
  const b = Math.min(length, Math.max(a + 1, Math.round(to * sampleRate)));
  const frames = Math.max(1, Math.round(warp ? warp.duration * sampleRate : (b - a) / speed));
  const map = positionMap(speed, warp, sampleRate);
  if (!identities.has(source)) identities.set(source, ++nextId);
  const id = identities.get(source);
  const count = Math.ceil(frames / sampleRate);
  const span = Math.ceil(frames / count);
  function block(k) {
    const first = k * span, end = Math.min(first + span, frames);
    const start = Math.min(b - 1, a + Math.round(map.source(first)));
    const last = k === count - 1 ? b : Math.min(b, Math.max(start + 1, a + Math.round(map.source(end))));
    const local = localWarp(warp, first / sampleRate, end / sampleRate, (start - a) / sampleRate);
    const key = [id, start, last, +reverse, count > 1, end - first, local ? JSON.stringify(local) : ''].join('/');
    const entry = cache.get(key);
    if (entry) {
      cache.delete(key);
      cache.set(key, entry);
      return entry.buffer;
    }
    const channels = Array.from({ length: numberOfChannels }, (_, c) => {
      const pcm = source.getChannelData(c);
      return reverse ? pcm.slice(length - last, length - start).reverse() : pcm.subarray(start, last);
    });
    const out = wsola(channels, (last - start) / (end - first), local, sampleRate);
    // Web Audio rounds a source's offset and its stop time on different
    // sample grids. Keep guard frames for interpolation until the scheduled
    // switch. They do not count toward the logical duration of the block.
    const buffer = new AudioBuffer({ numberOfChannels, length: end - first + (count > 1 ? 32 : 0), sampleRate });
    out.forEach((data, c) => {
      buffer.copyToChannel(data, c);
      if (count > 1) buffer.getChannelData(c).fill(data.at(-1), data.length);
    });
    remember(key, buffer);
    return buffer;
  }
  return count === 1 ? block(0) : { block, span, count, sampleRate, duration: frames / sampleRate };
}
