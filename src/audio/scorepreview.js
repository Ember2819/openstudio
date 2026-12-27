/** Audition a frozen score through its real channels. Schedule a short
 * interval at a time so a half-hour log never allocates half an hour of audio.
 * These voices bypass live input, the recorder and the score log itself. */
export function playScore(app, notes, start, end, position, done) {
  const { store, engine } = app;
  engine.ensure();
  const step = 15 / store.project.bpm;
  const base = engine.ctx.currentTime + 0.05 - start * step;
  const channels = new Map(store.project.channels.map((ch) => [ch.id, ch]));
  const voices = new Set();
  let index = 0, timer;
  function stop() {
    clearInterval(timer);
    for (const voice of voices) engine.stopPreview(voice);
    voices.clear();
  }
  function schedule() {
    try {
      const now = engine.ctx.currentTime;
      const at = Math.max(start, (now - base) / step);
      if (at >= end) { stop(); done(); return; }
      position(at);
      for (const voice of voices) if (voice.end <= now) voices.delete(voice);
      while (index < notes.length && base + notes[index].s * step < now + 0.1) {
        const n = notes[index++];
        const ch = channels.get(n.channel);
        if (!ch || n.s < start || n.s + n.l < at) continue;
        const voice = engine.playNote(ch, n.p, n.v, base + n.s * step, n.l * step, { preview: true });
        if (voice) voices.add(voice);
      }
    } catch (error) { stop(); done(error); }
  }
  timer = setInterval(schedule, 25);
  return stop;
}
