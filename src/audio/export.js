import { TempoMap } from '../tempo.js';
import { checkStep } from '../timeline.js';
import { checkCancelled, encodingProgress } from './encode.js';
import { MASTER_CEILING_DB } from './effects.js';
import { encodeFlac } from './flac.js';
import { encodeMp3, MP3_BITRATES } from './mp3.js';
import { renderSteps } from './render.js';
import { encodeWavAsync } from './wav.js';

/** Resolve the musical range and the exact frames that will be written.
 * Dry run for the dialog, shared by desktop and agent renders. */
export function exportPlan(store, options = {}) {
  const {
    scope = 'auto', range, sampleRate = 44100, format = 'wav', bits, bitrate,
    tailMode = 'leave', dither = false, limiter = true, insertEffects = true, masterEffects = true,
  } = options;
  const mode = scope === 'loop' ? 'song' : scope === 'auto' ? store.project.mode : scope;
  if (!['song', 'pattern'].includes(mode)) throw new Error('Choose Song, Loop or Pattern.');
  if (scope === 'loop' && range) throw new Error('Choose either the playlist loop or a custom range.');
  const pattern = options.pattern == null ? store.currentPattern : store.pattern(options.pattern);
  if (mode === 'pattern' && !pattern) throw new Error('Select a pattern to export.');
  const steps = mode === 'song' ? store.playlistEndStep() : store.patternSteps(pattern);
  if (steps <= 0) throw new Error('The playlist is empty. Choose Pattern or add some clips first.');
  const region = scope === 'loop' ? store.project.loop : range;
  if (scope === 'loop' && !region) throw new Error('Set a loop on the playlist ruler first.');
  const from = checkStep(region?.start ?? 0);
  const to = checkStep(region?.end ?? steps);
  if (from >= to || from >= steps) throw new Error('Choose a start inside the music and an end after it.');
  // Allow a selection to include silence up to the next song bar. Pattern playback would repeat.
  if (mode === 'pattern' && to > steps) throw new Error('The range extends beyond the end of the pattern.');
  if (!['leave', 'cut', 'wrap'].includes(tailMode)) throw new Error('Choose Leave, Cut or Wrap for the tail.');
  const tail = tailMode === 'cut' ? 0 : options.tail ?? 3;
  if (!Number.isFinite(tail) || tail < 0 || tail > 20) throw new Error('Choose a tail between 0 and 20 seconds.');
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) throw new Error('Choose a sample rate between 8000 and 96000 Hz.');
  if (!['wav', 'flac', 'mp3'].includes(format)) throw new Error('Choose WAV, FLAC or MP3.');
  if (format === 'mp3') {
    if (bits != null || dither) throw new Error('Bit depth and dither apply to PCM audio. Set the MP3 bitrate instead.');
    if (bitrate != null && !MP3_BITRATES.includes(bitrate)) throw new Error('Choose a supported MP3 bitrate.');
  } else {
    if (bitrate != null) throw new Error('Bitrate only applies to MP3.');
    if (bits != null && ![16, 24].includes(bits) && !(bits === 32 && format === 'wav')) {
      throw new Error('Choose 16-bit or 24-bit PCM, or 32-bit float for WAV.');
    }
    if (bits === 32 && dither) throw new Error('Dithering applies to integer audio only.');
  }
  const tempo = new TempoMap(store, mode);
  const span = tempo.timeAt(to) - tempo.timeAt(from);
  const bodyFrames = Math.max(1, Math.round(span * sampleRate));
  const tailFrames = Math.round(tail * sampleRate);
  const frames = bodyFrames + (tailMode === 'leave' ? tailFrames : 0);
  // Web Audio's built-in compressor delays the master by 6 ms. Give the final
  // samples room to clear it, then trim only the master, never the inserts.
  const latency = limiter ? Math.floor(sampleRate * 0.006) : 0;
  const frameCount = bodyFrames + tailFrames + latency;
  if (!Number.isSafeInteger(frameCount) || frameCount > 0x7fffffff) throw new Error('The render is too long. Choose a shorter range.');
  return {
    mode, pattern: mode === 'pattern' ? pattern.id : undefined, steps, from, to,
    bars: (to - from) / store.barSteps, sampleRate, frames, bodyFrames, tailFrames,
    frameCount, latency, seconds: frames / sampleRate, renderSeconds: (bodyFrames + tailFrames) / sampleRate,
    format, ...(format === 'mp3' ? { bitrate: bitrate ?? 320 } : { bits: bits ?? 16, dither }),
    tail, tailMode, limiter, insertEffects, masterEffects,
  };
}

/** Make every render option local to this operation. */
export function exportStore(store, plan, solo) {
  const copy = store.renderCopy({ mode: plan.mode, pattern: plan.pattern, solo });
  copy.project.mixer.forEach((m, i) => {
    if (!(i === 0 ? plan.masterEffects : plan.insertEffects)) {
      for (const slot of m.fx) if (slot) slot.on = false;
    }
  });
  return copy;
}

export function renderOptions(plan) {
  const { sampleRate, from, tail, frameCount, bodyFrames, limiter, to, steps } = plan;
  return {
    sampleRate, from, tail, frameCount, limiter,
    until: to < steps ? bodyFrames / sampleRate : undefined,
  };
}

/** Use a view of the stereo pair to avoid allocating another song-sized buffer.
 * The caller owns the rendered samples. A long tail can wrap more than once. */
export async function exportBuffer(raw, plan, { master = true, signal } = {}) {
  checkCancelled(signal);
  const { frames, tailFrames, sampleRate, tailMode, limiter } = plan;
  const start = master ? plan.latency : 0;
  const data = [raw.getChannelData(0), raw.getChannelData(1)];
  const channels = data.map((ch) => ch.subarray(start, start + frames));
  if (tailMode === 'wrap' && tailFrames > 0) {
    let peak = 0;
    for (let c = 0; c < channels.length; c++) {
      const out = channels[c], src = data[c];
      for (let i = 0; i < tailFrames; i++) {
        if (i > 0 && i % 262144 === 0) await encodingProgress(0, null, signal);
        const j = i % frames;
        out[j] += src[start + frames + i];
        if (i + frames >= tailFrames) peak = Math.max(peak, Math.abs(out[j]));
      }
    }
    // Folding happens after the safety limiter. Preserve stereo balance and
    // the master ceiling. Float stems keep their full headroom.
    const limit = 10 ** (MASTER_CEILING_DB / 20);
    if (master && limiter && peak > limit) {
      const scale = limit / peak;
      for (const out of channels) {
        for (let i = 0; i < out.length; i++) {
          if (i > 0 && i % 262144 === 0) await encodingProgress(0, null, signal);
          out[i] *= scale;
        }
      }
    }
  }
  return { numberOfChannels: 2, length: frames, duration: frames / sampleRate, sampleRate, getChannelData: (c) => channels[c] };
}

export async function renderExport(snapshot, plan, { signal, onProgress } = {}) {
  const raw = await renderSteps(snapshot, plan.to, { ...renderOptions(plan), signal, onProgress, view: true });
  return exportBuffer(raw, plan, { signal });
}

export function encodeExport(buffer, plan, options = {}) {
  if (plan.format === 'mp3') return encodeMp3(buffer, { ...options, bitrate: plan.bitrate });
  const encode = plan.format === 'flac' ? encodeFlac : encodeWavAsync;
  return encode(buffer, { ...options, bits: plan.bits, dither: plan.dither });
}
