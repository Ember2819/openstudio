// Tap the effect only while the editor is visible. A mono analysis mix
// would cancel left/right signals of opposite polarity and under-read peaks.
function stereoPeak(source) {
  const ctx = source.context;
  const splitter = ctx.createChannelSplitter(2);
  source.connect(splitter);
  const channels = [0, 1].map((i) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2 ** Math.ceil(Math.log2(ctx.sampleRate / 20));
    splitter.connect(analyser, i);
    return analyser;
  });
  const values = new Float32Array(channels[0].fftSize);
  return {
    read(elapsed, frames = 0) {
      let peak = 0;
      const end = values.length - frames;
      const start = Math.max(0, end - Math.max(128, Math.ceil(elapsed * ctx.sampleRate)));
      for (const node of channels) {
        node.getFloatTimeDomainData(values);
        for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(values[i]));
      }
      return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    },
    dispose() {
      try { source.disconnect(splitter); } catch { /* slot already disconnected */ }
      splitter.disconnect();
    },
  };
}

export const seconds = 6;
export function dynamicsMeter() {
  let effect, input, output, last;
  const history = [];
  function stop() {
    input?.dispose();
    output?.dispose();
    effect = input = output = last = null;
  }
  function read(fx, frozen, frames = 0) {
    if (fx !== effect) {
      stop();
      if (!fx) return;
      effect = fx;
      input = stereoPeak(fx.input);
      output = stereoPeak(fx.output);
    }
    if (!fx) return;
    const now = fx.input.context.currentTime;
    if (frozen) { last = now; return; }
    // Store elapsed audio time with each point so a slow frame or a
    // display refresh-rate change doesn't stretch the graph.
    const elapsed = last == null ? 1 / 60 : now - last;
    if (elapsed < 1 / 90) return;
    last = now;
    const time = (history.at(-1)?.time || 0) + elapsed;
    const reduction = Math.min(0, fx.dynamics[0].reduction || 0);
    // Compare the input that fed this output window, accounting for
    // compressor look-ahead and the platform's oversampling filters.
    history.push({ time, input: input.read(elapsed, frames), output: output.read(elapsed), reduction });
    while (history.length && history[0].time < time - seconds) history.shift();
  }
  return { read, stop, history };
}
