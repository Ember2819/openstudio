import { startAudioClip } from './cliptime.js';
import { audioJoins } from './clipfades.js';

/** A/B the same phrase without touching the Playlist or its mute flags.
 * Schedule a short lookahead, so changing the pass cancels only a handful
 * of pending voices even in a heavily edited comp. */
export function takePreview(app, tempo, changed) {
  const { store, engine } = app;
  const voices = new Set();
  let timer, run;
  const now = () => engine.ctx.currentTime;
  const elapsed = () => Math.max(0, now() - run.time);
  function position() {
    if (!run) return null;
    const sec = run.loop ? elapsed() % run.duration : Math.min(run.duration, elapsed());
    return tempo.stepAt(run.origin + sec);
  }
  function stop() {
    clearInterval(timer);
    for (const voice of voices) engine.stopPreview(voice);
    voices.clear();
    run = null;
    changed();
  }
  function tick() {
    const time = now();
    for (const voice of voices) if (voice.end <= time) voices.delete(voice);
    if (app.transport.playing || (!run.loop && elapsed() >= run.duration)) return stop();
    // Advance in whole loops after the webview was suspended in the background.
    if (run.loop && time >= run.time + run.duration) {
      run.time += Math.floor(elapsed() / run.duration) * run.duration;
      if (run.passTime < run.time) { run.passTime = run.time; run.next = 0; }
    }
    try {
      while (run.passTime < time + 0.15) {
        if (run.next >= run.events.length) {
          if (!run.loop) break;
          run.next = 0;
          run.passTime += run.duration;
          continue;
        }
        const event = run.events[run.next];
        const when = run.passTime + event.offset;
        if (when >= time + 0.15) break;
        run.next++;
        const until = run.passTime + run.duration;
        if (until <= time) continue;
        const from = when >= time ? event.from : tempo.stepAt(run.origin + time - run.passTime);
        const voice = startAudioClip(engine, event.clip, event.sample, 'preview', Math.max(time, when), from,
          tempo.stepDur(from), tempo.varies ? tempo : null, until);
        if (voice) voices.add(voice);
      }
    } catch (err) { stop(); changed(err.message); }
  }

  function play(clips, range, loop = false, keepPosition = false) {
    const at = keepPosition && run ? position() : range.start;
    stop();
    const origin = tempo.timeAt(range.start), duration = tempo.timeAt(range.end) - origin;
    if (!(duration > 0)) return;
    const source = clips.map((c) => ({ ...c, mute: false }));
    const joins = audioJoins(source);
    const events = [];
    for (const c of source) {
      const clip = joins.has(c) ? joins.get(c) : c;
      if (!clip || clip.start + clip.len <= range.start || clip.start >= range.end) continue;
      const sample = store.samples.get(clip.sampleId);
      if (!sample?.buffer) throw new Error('The recording is unavailable.');
      const from = Math.max(range.start, clip.start);
      events.push({ clip, sample, from, offset: tempo.timeAt(from) - origin });
    }
    if (!events.length) throw new Error('There is no audio here. Choose another range.');
    events.sort((a, b) => a.offset - b.offset);
    engine.ensure();
    const time = now() - (at > range.start && at < range.end ? tempo.timeAt(at) - origin : 0);
    run = { time, passTime: time, origin, duration, loop: loop && duration >= 0.05, next: 0, events };
    timer = setInterval(tick, 25);
    tick();
    if (run) changed();
  }
  return { play, stop, position, get playing() { return !!run; } };
}
