import { clipSourceTime } from './audio/cliptime.js';
import { patchPad } from './audio/pads.js';
import { editSample } from './audio/sampleedit.js';
import { encodeWavAsync } from './audio/wav.js';
import { sampleTitle } from './samples.js';
import { watchProject } from './projectio.js';
import { clamp } from './util.js';

export const SAMPLE_DESTINATIONS = ['library', 'newSampler', 'sampler', 'layer', 'clip'];

function checkTarget(store, id, target) {
  const { kind, channel, index, layer, clip } = target;
  const ch = store.channel(channel);
  if (!SAMPLE_DESTINATIONS.includes(kind)) throw new RangeError('Choose a destination for this copy.');
  if (id == null && kind !== 'library' && kind !== 'newSampler') throw new RangeError('Save this file to the library or a new sampler.');
  if (kind === 'sampler') {
    if (ch?.type !== 'sampler' || ch.sampleId !== id) throw new RangeError('Choose the sampler that uses this recording.');
    if (ch.slices?.length || ch.zones?.length) throw new RangeError('Use a new sampler or the library to preserve the current slices or zones.');
    return ch.params;
  }
  if (kind === 'layer') {
    const part = ch?.pads?.[index]?.layers[layer];
    if (ch?.type !== 'pads' || part?.sampleId !== id) throw new RangeError('Choose the pad and layer that use this recording.');
    return part;
  }
  if (kind === 'clip') {
    const c = store.project.playlist.clips.find((x) => x.id === clip);
    if (c?.type !== 'audio' || c.sampleId !== id) throw new RangeError('Choose the audio clip that uses this recording.');
    return c;
  }
  return null;
}

/** The editor works in forward source coordinates. A reversed clip or
 * instrument trims from the other end, so translate its current selection. */
export function initialRegion(app, id, buffer, target) {
  const item = checkTarget(app.store, id, target);
  let start = 0, end = buffer.length;
  const reverse = !!item?.reverse;
  if (target.kind === 'clip') {
    const at = (step) => Math.round(clipSourceTime(item, step, app.transport.stepDur, app.transport.songTempo) * buffer.sampleRate);
    start = at(item.start);
    end = at(item.start + item.len);
  } else if (item) {
    start = Math.round(item.start * buffer.length);
    end = Math.round(item.end * buffer.length);
  }
  start = clamp(start, 0, buffer.length);
  end = clamp(end, 0, buffer.length);
  if (start >= end) return { start: 0, end: buffer.length, reverse };
  return reverse ? { start: buffer.length - end, end: buffer.length - start, reverse } : { start, end, reverse };
}

/** Open one source. Preview and publication share the actual buffer so an
 * audition never needs to rerun the DSP. A commit is one synchronous edit
 * after decoding, processing and encoding have all succeeded. */
export async function openSampleCopy(app, id, target = { kind: 'library' }, external) {
  const { store, engine, signal } = app;
  // A file opened directly from the Browser has no project id. Keep the
  // source out of history and the saved sample bank, even after publication.
  const source = id == null ? external : store.samples.get(id);
  if (!source) throw new RangeError('No sample with id ' + id);
  checkTarget(store, id, target);
  const unchanged = watchProject(store);
  const verify = (local) => {
    signal?.throwIfAborted();
    local?.throwIfAborted();
    if (!unchanged()) throw new RangeError('The project changed during sample editing. Reopen the sample to use the latest version.');
  };
  const buffer = source.buffer ?? await engine.ensureSample(id);
  verify();
  if (!buffer) throw new RangeError('This sample could not be decoded.');
  const name = sampleTitle(source.name) + ' edit.wav';

  async function render(options, progress = {}) {
    return editSample(buffer, options, {
      createBuffer: (channels, frames, rate) => engine.ctx.createBuffer(channels, frames, rate),
      signal, ...progress,
    });
  }

  async function publish(result, destination = target, filename = name, progress = {}) {
    verify(progress.signal);
    checkTarget(store, id, destination);
    const output = result.buffer;
    const data = await encodeWavAsync(output, { bits: 32, signal, ...progress });
    verify(progress.signal);
    const { kind, channel, index, layer, clip } = destination;
    const item = checkTarget(store, id, destination);
    const label = (filename.trim().replace(/\.wav$/i, '') || sampleTitle(name)) + '.wav';
    return store.transaction(() => {
      const sample = store.addSample(label, data, output);
      const detail = { sample, name: label, destination: kind };
      if (kind === 'newSampler') {
        const ch = store.addChannel({ type: 'sampler', name: sampleTitle(label), sampleId: sample, mixer: store.freeMixerTrack() ?? 0 });
        detail.channel = ch.id;
      } else if (kind === 'sampler') {
        const ch = store.channel(channel);
        ch.sampleId = sample;
        // The new recording already contains its trim and reversal.
        const { start, end, reverse } = result.info;
        const remap = (value) => {
          const frame = (item.reverse ? 1 - value : value) * buffer.length;
          const normalized = clamp((frame - start) / (end - start), 0, 1);
          return reverse ? 1 - normalized : normalized;
        };
        const a = remap(item.loopStart), b = remap(item.loopEnd);
        const [loopStart, loopEnd] = Math.abs(a - b) < 1e-9 ? [0, 1] : [Math.min(a, b), Math.max(a, b)];
        Object.assign(ch.params, { start: 0, end: 1, reverse: false, loopStart, loopEnd });
        store.emit('channels');
        detail.channel = ch.id;
      } else if (kind === 'layer') {
        const ch = store.channel(channel);
        const layers = ch.pads[index].layers.slice();
        layers[layer] = { ...item, sampleId: sample, start: 0, end: 1, reverse: false };
        store.setPads(channel, patchPad(store, ch.pads, index, { layers }));
        Object.assign(detail, { channel, pad: index + 1, layer: layer + 1 });
      } else if (kind === 'clip') {
        const len = item.stretch?.bpm > 0 ? output.duration * item.stretch.bpm / 15 :
          app.transport.songTempo.stepsForDuration(item.start, output.duration);
        item.sampleId = sample;
        item.offset = 0;
        delete item.reverse;
        item.len = Math.min(item.len, len);
        for (const key of ['fadeIn', 'fadeOut']) if (item[key] > item.len) item[key] = item.len;
        detail.clip = clip;
        store.emit('playlist');
      }
      store.emit('sampleReady', sample);
      return detail;
    });
  }
  return { name, buffer, render, publish, verify, initial: initialRegion(app, id, buffer, target) };
}
