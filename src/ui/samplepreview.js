// Audition through the monitor path without creating a channel, moving the
// song transport or leaving an orphaned loop after the editor closes.
export function samplePreview(engine, view, onStop) {
  let voice, frame;
  function stop() {
    cancelAnimationFrame(frame);
    if (voice) {
      const { src, gain } = voice;
      voice = null;
      const t = engine.ctx.currentTime;
      src.onended = null;
      gain.gain.setTargetAtTime(0, t, 0.001);
      src.stop(t + 0.006);
    }
    view.position(null);
    onStop();
  }

  function start({ buffer, info }, loop) {
    const { ctx } = engine;
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    src.loop = loop;
    src.connect(gain).connect(engine.track(0).input);
    const t = ctx.currentTime;
    src.start(t);
    voice = { src, gain };
    src.onended = () => { if (voice?.src === src) { voice = null; stop(); } };
    function tick() {
      if (voice?.src !== src) return;
      const position = Math.max(0, Math.floor((ctx.currentTime - t) * info.sampleRate));
      const i = src.loop ? position % info.frames : Math.min(position, info.frames - 1);
      view.position(info.reverse ? info.end - 1 - i : info.start + i);
      frame = requestAnimationFrame(tick);
    }
    tick();
  }
  return { start, stop, loop(value) { if (voice) voice.src.loop = value; } };
}
