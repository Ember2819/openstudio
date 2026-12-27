/** Seconds between song steps. Constant-tempo playback avoids looking up the map at note rate. */
export const secondsBetween = (tempo, sd, a, b) => tempo ? tempo.timeAt(b) - tempo.timeAt(a) : (b - a) * sd;

/** Map the displayed clip to its source, in seconds before reversal or pitch compensation. */
export function clipSourceTime(clip, step, sd, tempo) {
  const offset = clip.offset || 0;
  return clip.stretch?.bpm > 0
    ? (offset + step - clip.start) * 15 / clip.stretch.bpm
    : secondsBetween(tempo, sd, clip.start - offset, step);
}

/**
 * Play one continuous source through tempo changes. Natural audio follows elapsed seconds;
 * a tempo-locked loop consumes one source sixteenth per project step. Transposition uses
 * a compensating stretch so it doesn't shorten the loop.
 */
export function startAudioClip(engine, clip, sample, mixer, when, lo, sd, tempo, until) {
  const start = clip.start;
  const offset = clip.offset || 0;
  const elapsed = (a, b) => secondsBetween(tempo, sd, a, b);
  const st = clip.stretch;
  const unit = st?.bpm > 0 ? 15 / st.bpm : 0;
  const pitch = clip.pitch ? 2 ** (clip.pitch / 12) : 1;
  const into = elapsed(start, lo);
  let end = start + clip.len;
  if (unit && Number.isFinite(sample.buffer.duration)) end = Math.min(end, start - offset + sample.buffer.duration / unit);
  if (lo >= end) return;
  const time = elapsed(lo, end);
  const options = {
    reverse: clip.reverse,
    ...(until == null ? {} : { until }),
    fadeIn: elapsed(start, Math.min(end, start + (clip.fadeIn || 0))),
    fadeOut: elapsed(Math.max(start, end - (clip.fadeOut || 0)), end),
    fadeInRange: clip.fadeInRange, fadeInCurve: clip.fadeInCurve, fadeInTension: clip.fadeInTension,
    fadeOutRange: clip.fadeOutRange, fadeOutCurve: clip.fadeOutCurve, fadeOutTension: clip.fadeOutTension,
    into,
    rate: pitch,
  };
  let sourceOffset = clipSourceTime(clip, lo, sd, tempo) * pitch;
  let speed = 1 / pitch;
  let warp = null;
  if (unit) {
    if (st.mode === 'resample') {
      options.rate = unit / sd * pitch;
      if (tempo) {
        let rate = options.rate;
        for (let step = Math.floor(lo) + 1; step < end; step++) {
          const next = unit / tempo.stepDur(step) * pitch;
          if (next !== rate) (options.rates ??= []).push({ time: elapsed(lo, step), rate: next });
          rate = next;
        }
      }
    } else {
      speed = unit / sd / pitch;
      sourceOffset = (offset + lo - start) * sd * pitch;
      if (tempo) {
        // The entire warp is shared on seeks. Each anchor maps a time in the
        // stretched buffer to a position in the original, in seconds.
        const anchors = [];
        const anchor = (step) => {
          const rate = unit / tempo.stepDur(step) / pitch;
          if (rate !== anchors.at(-1)?.rate) anchors.push({ time: elapsed(start, step) * pitch, source: (offset + step - start) * unit, rate });
        };
        anchor(start);
        for (let step = Math.floor(start) + 1; step < end; step++) anchor(step);
        if (anchors.length > 1) {
          warp = { anchors, duration: elapsed(start, end) * pitch, reverse: !!clip.reverse };
          speed = 1;
          sourceOffset = into * pitch;
          options.reverse = false; // reverse the input before applying a time-varying stretch
        }
      }
    }
  }
  const buffer = (warp || Math.abs(speed - 1) > 1e-4) && engine.stretchedBuffer
    ? engine.stretchedBuffer(sample, speed, warp) : sample.buffer;
  const voice = engine.playAudio(buffer, mixer, when, sourceOffset, time, clip.gain ?? 1, options);
  if (voice && typeof voice === 'object') voice.clipId = clip.id;
}
