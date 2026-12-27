import { watchProject } from '../projectio.js';
import { TempoMap } from '../tempo.js';
import { MAX_CLIP_GAIN } from './clipgain.js';
import { sourceRange } from './cliprange.js';

// Measure the recording inside the trim before fades and effects. Cache
// repeated references by exact source frame range for this operation only.
export async function clipLevels(app, clips, { together = false, peakDb = -1 } = {}) {
  if (!clips.length || clips.some((c) => c.type !== 'audio')) throw new RangeError('Select one or more audio clips.');
  if (!Number.isFinite(peakDb) || peakDb < -96 || peakDb > 0) throw new RangeError('Choose a peak between −96 and 0 dBFS.');
  const { store, signal } = app;
  const unchanged = watchProject(store);
  const map = new TempoMap(store, 'song');
  const cache = new Map();
  const rows = [];
  let largest = 0, maxGain = 0, last = performance.now();
  for (const c of clips) {
    signal?.throwIfAborted();
    const buffer = store.samples.get(c.sampleId)?.buffer ?? await app.engine.ensureSample(c.sampleId);
    if (!buffer?.getChannelData) throw new RangeError('Could not decode a selected recording.');
    const { from, to } = sourceRange(c, map);
    const a = Math.min(buffer.length, Math.round(from * buffer.sampleRate));
    const b = Math.min(buffer.length, Math.round(to * buffer.sampleRate));
    const start = c.reverse ? buffer.length - b : a;
    const end = c.reverse ? buffer.length - a : b;
    const key = [c.sampleId, start, end].join('/');
    let peak = cache.get(key);
    if (peak == null) {
      peak = 0;
      for (let j = 0; j < buffer.numberOfChannels; j++) {
        const pcm = buffer.getChannelData(j);
        for (let block = start; block < end; block += 262144) {
          const limit = Math.min(block + 262144, end);
          for (let i = block; i < limit; i++) peak = Math.max(peak, Math.abs(pcm[i]));
          if (performance.now() - last > 12) {
            await new Promise((done) => setTimeout(done, 0));
            signal?.throwIfAborted();
            last = performance.now();
          }
        }
      }
      if (!Number.isFinite(peak)) throw new RangeError('Invalid audio in the selected range.');
      cache.set(key, peak);
    }
    const gain = c.gain ?? 1;
    rows.push({ clip: c, peak, gain });
    largest = Math.max(largest, peak * gain);
    maxGain = Math.max(maxGain, gain);
  }
  signal?.throwIfAborted();
  const current = new Set(store.project.playlist.clips);
  if (!unchanged() || clips.some((c) => !current.has(c))) throw new RangeError('The project changed while measuring audio. Select the clips again.');
  if (together ? !largest : !rows.some((r) => r.peak)) throw new RangeError('There is no audible signal in this selection.');

  const target = 10 ** (peakDb / 20);
  const factor = together ? Math.min(target / largest, MAX_CLIP_GAIN / maxGain) : 1;
  return rows.map(({ clip, peak, gain }) => ({
    clip, peak,
    gain: together ? Math.min(MAX_CLIP_GAIN, gain * factor) : peak ? Math.min(MAX_CLIP_GAIN, target / peak) : gain,
  }));
}
