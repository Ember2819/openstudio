// One gain envelope spans the entire voice. Buffer switches do not retrigger
// a fade or reset playback-rate automation. The offset is in processed
// seconds, while the automation and scheduling clock use song seconds.
export function* clipBlocks(stream, offset, length, rate, changes = []) {
  const { span, count, sampleRate } = stream;
  // Web Audio samples playbackRate only once per render quantum. Split
  // at each rate landmark as well as every block boundary, so a late rate
  // change can't consume the end of the current block before the next starts.
  let anchor = 0, source = offset, change = 0, at = 0;
  let i = Math.floor((offset * sampleRate + 1e-6) / span);
  while (i < count && at < length) {
    const edge = Math.min(stream.duration, (i + 1) * span / sampleRate);
    const boundary = anchor + (edge - source) / rate;
    const next = changes[change];
    const end = Math.min(length, boundary, next?.time ?? Infinity);
    const position = source + (at - anchor) * rate;
    if (end > at + 1e-10) {
      yield { index: i, offset: Math.max(0, position - i * span / sampleRate), start: at, end, rate };
    }
    if (end === length) break;
    if (boundary <= end + 1e-10) i++;
    if (next && next.time <= end + 1e-10) {
      source += (next.time - anchor) * rate;
      anchor = next.time;
      rate = next.rate;
      change++;
    }
    at = end;
  }
}

const AHEAD = 0.18;

export function playBlocks(engine, voice, stream, parts, first) {
  const { ctx } = engine;
  const start = voice.t0;
  voice.blockEnds = new WeakMap();
  let current = first;
  let timer;
  function schedule() {
    while (current) {
      const { piece } = current;
      const when = start + piece.start;
      const end = Math.min(start + piece.end, voice.cutEnd ?? Infinity);
      if (when >= end) return;
      const wait = when - ctx.currentTime - AHEAD;
      if (wait > Math.max(0.01, 129 / ctx.sampleRate)) {
        if (engine.atRenderTime) { engine.atRenderTime(when - AHEAD, schedule); return; }
        if (!engine.offline) {
          timer = setTimeout(schedule, Math.max(5, wait * 1000));
          voice.cancelPending = () => {
            if (voice.cutEnd <= when) { clearTimeout(timer); current = null; }
          };
          return;
        }
      }
      if (end > ctx.currentTime) {
        const node = ctx.createBufferSource();
        node.buffer = current.buffer ?? stream.block(piece.index);
        node.playbackRate.value = piece.rate;
        node.connect(voice.out);
        voice.nodes.push(node);
        node.onended = () => {
          const i = voice.nodes.indexOf(node);
          if (i >= 0) voice.nodes.splice(i, 1);
          node.disconnect();
        };
        node.start(when, piece.offset);
        node.stop(end);
        voice.blockEnds.set(node, end);
      }
      const pieceNext = parts.next().value;
      current = pieceNext ? { piece: pieceNext } : null;
    }
    voice.cancelPending = null;
  }
  schedule();
}
