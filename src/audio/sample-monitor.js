import { clamp } from '../util.js';

/** A single audition on the master, separate from sequenced voices. Use
 * the audio clock for the playhead and short fade-outs for rapid switching.
 * A suspended UI or background tab must still respect the preview limit. */
export function sampleMonitor(engine, ended) {
  const { ctx } = engine;
  let current;
  function stop() {
    if (!current) return;
    const { source, envelope } = current;
    current = null;
    const time = ctx.currentTime;
    envelope.gain.cancelScheduledValues(time);
    envelope.gain.setTargetAtTime(0, time, 0.001);
    source.stop(time + 0.006);
  }

  function play(buffer, { start = 0, loop = false, limit = Infinity, gain = 1 } = {}) {
    stop();
    engine.ensure();
    const source = ctx.createBufferSource();
    const envelope = ctx.createGain();
    const volume = ctx.createGain();
    source.buffer = buffer;
    source.loop = loop;
    volume.gain.value = gain;
    source.connect(envelope).connect(volume).connect(engine.track(0).input);
    start = clamp(start, 0, buffer.duration - 1 / buffer.sampleRate);
    const time = ctx.currentTime;
    // Preserve the initial transient on normal playback. Seek into a
    // non-zero waveform with a short fade to avoid clicks.
    if (start > 0) {
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(1, time + 0.002);
    }
    source.onended = () => {
      source.disconnect();
      envelope.disconnect();
      volume.disconnect();
      if (current?.source !== source) return;
      current = null;
      ended();
    };
    source.start(time, start);
    if (!loop && limit < buffer.duration - start) {
      envelope.gain.setTargetAtTime(0, time + limit - 0.006, 0.001);
      source.stop(time + limit);
    }
    current = { source, envelope, volume, time, start };
  }

  function position() {
    if (!current) return null;
    const { source, time, start } = current;
    const elapsed = start + Math.max(0, ctx.currentTime - time);
    const length = source.buffer.duration;
    return source.loop ? elapsed % length : Math.min(length, elapsed);
  }
  return {
    play, stop, position,
    level(value) { current?.volume.gain.setTargetAtTime(value, ctx.currentTime, 0.01); },
    loop(value) { if (current) current.source.loop = value; },
    get playing() { return !!current; },
  };
}
