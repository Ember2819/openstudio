import { sampleMonitor } from '../audio/sample-monitor.js';

// Audition the processed buffer, but show position in source frames.
export function samplePreview(engine, view, onStop) {
  const monitor = sampleMonitor(engine, stop);
  let frame;
  function stop() {
    cancelAnimationFrame(frame);
    monitor.stop();
    view.position(null);
    onStop();
  }

  function start({ buffer, info }, loop) {
    cancelAnimationFrame(frame);
    monitor.play(buffer, { loop });
    function tick() {
      const position = monitor.position();
      if (position == null) return;
      const i = Math.min(Math.floor(position * info.sampleRate), info.frames - 1);
      view.position(info.reverse ? info.end - 1 - i : info.start + i);
      frame = requestAnimationFrame(tick);
    }
    tick();
  }
  return { start, stop, loop: monitor.loop };
}
