/**
 * A mono phrase has one oscillator bank. A short note can temporarily
 * cover a longer one. Keep only notes that will be heard again and pop
 * them in time order, even if the original clips or hits were unsorted.
 */
export class MonoQueue {
  pending = [];
  held = new Map();

  clear() {
    this.pending.length = 0;
    this.held.clear();
  }

  cut(engine, ids, when, keepPlaying, channels) {
    const keep = (e, id) => (e.at < when || !channels?.has(id)) &&
      (!ids.has(e.clipId) || (e.at < when && keepPlaying?.has(e.clipId)));
    this.pending = this.pending.filter((e) => keep(e, e.ch.id));
    for (const [id, stack] of this.held) {
      const left = stack.filter((e) => keep(e, id) && e.end > when);
      if (left.length === stack.length) continue;
      if (!left.length) { this.held.delete(id); continue; }
      // Muting the lower note shortens the phrase. Muting the upper
      // one brings the return forward, without retriggering the amp.
      this.held.set(id, left);
      const { voice, pitch, glide, clipId, at } = left.at(-1);
      if (left.at(-1) !== stack.at(-1) || left[0] !== stack[0]) {
        engine.retargetMono(id, voice, pitch, Math.max(when, at), glide, left[0].end);
        voice.clipId = clipId;
      }
    }
  }

  // Finish just this scheduling window. Scheduling every future return
  // again on each key press would be quadratic for deeply nested notes.
  advance(engine, id, time) {
    const stack = this.held.get(id);
    if (!stack) return;
    while (stack.length && stack.at(-1).end <= time + 1e-9) {
      const { end } = stack.pop();
      const next = stack.at(-1);
      if (next && next.voice.cutAt == null) {
        const { voice, pitch, glide, clipId } = next;
        engine.retargetMono(id, voice, pitch, end, glide);
        voice.clipId = clipId;
      }
    }
    if (!stack.length || stack[0].voice.cutAt != null) this.held.delete(id);
    else return stack;
  }

  flush(engine, until) {
    if (this.pending.length) {
      this.pending.sort((a, b) => a.at - b.at || Number(!!a.n.sl) - Number(!!b.n.sl));
      let count = 0;
      for (const { ch, n, at, duration, clipId, elapsed } of this.pending) {
        if (at >= until - 1e-9) break; // swing can push an onset into the following step
        count++;
        const stack = this.advance(engine, ch.id, at) ?? [];
        if (n.sl) {
          engine.playNote(ch, n.p, n.v, at, duration, n, elapsed);
          continue;
        }
        const end = at + duration;
        // Covered notes with earlier releases never take priority again.
        while (stack.length && stack.at(-1).end <= end + 1e-9) stack.pop();
        const remaining = stack.length ? stack[0].end - at : duration;
        const voice = engine.playNote(ch, n.p, n.v, at, remaining, n, elapsed);
        if (!voice) continue;
        if (stack[0]?.voice !== voice) stack.length = 0;
        voice.clipId = clipId;
        stack.push({ voice, clipId, at, pitch: voice.pitchAbs, glide: ch.params.glide || 0, end });
        this.held.set(ch.id, stack);
      }
      this.pending.splice(0, count);
    }
    for (const id of this.held.keys()) this.advance(engine, id, until);
  }
}

export function scheduleNote(engine, ch, n, at, duration, clipId, elapsed = 0) {
  if (engine.mono && ch.type === 'synth' && ch.params.mono) {
    engine.mono.pending.push({ ch, n, at, duration, clipId, elapsed });
    return;
  }
  const props = n.sl || n.pan || n.fine || n.mx || n.my || elapsed ? n : null;
  const voice = engine.playNote(ch, n.p, n.v, at, duration, props, elapsed);
  if (voice && typeof voice === 'object' && !n.sl && clipId != null) voice.clipId = clipId;
}
