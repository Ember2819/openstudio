// The scheduler works ahead of the audio thread. Keep the discontinuities,
// including any already queued when Record is switched on between steps.
export function captureStart(transport) {
  const now = transport.ctx.currentTime;
  const first = transport.queue[0];
  const waiting = !first || first.time >= now;
  const t0 = waiting ? Math.max(now, first?.time ?? transport.nextTime) : now;
  const step0 = waiting ? first?.step ?? transport.resumeStep : transport.position();
  const take = { t0, step0, jumps: [] };
  const range = transport.punchRange;
  if (range) {
    take.range = range;
    if (step0 < range.start || step0 >= range.end) {
      take.t0 = Infinity; // do not retain input during the lead-in
      take.step0 = null;
    }
  }
  for (const span of transport.queue) captureSpan(take, span);
  return take;
}

export function captureSpan(take, span) {
  const { time, step, dur, to, jump, wrapped, loopStart } = span;
  if (take.range) {
    const { start, end } = take.range;
    if (to <= start || step >= end) return;
    const first = Math.max(step, start);
    const at = time + (first - step) * dur;
    if (take.t0 === Infinity) {
      take.t0 = at;
      take.step0 = first;
    } else if (at > take.t0 && (jump || first === start)) {
      take.jumps.push({ time: at, step: first, wrapped });
    }
    // The timer callback can arrive a block or two late. Cut at the
    // scheduled boundary, even when it is in the middle of a beat.
    if (jump) take.end = null;
    if (to >= end) take.end = time + (end - step) * dur;
    return;
  }
  if (time < take.t0 && time + (to - step) * dur <= take.t0) return;
  if (jump && time >= take.t0) {
    if (time === take.t0) take.step0 = step;
    else take.jumps.push({ time, step, wrapped });
  }
  if (loopStart != null && step <= loopStart && loopStart < to) {
    const at = time + (loopStart - step) * dur;
    if (at > take.t0 && !(jump && step === loopStart)) take.jumps.push({ time: at, step: loopStart, entry: true });
  }
}

// Seeking discards the lookahead. Leave a gap for the scheduler's fresh
// lead-in so it doesn't become extra material on the preceding clip.
export function captureSeek(take, time) {
  take.end = null;
  if (take.range && time <= take.t0) {
    take.t0 = Infinity;
    take.step0 = null;
    take.jumps = [];
    return;
  }
  take.jumps = take.jumps.filter((j) => j.time < time);
  if (time > take.t0) take.jumps.push({ time, step: null });
  else { take.t0 = time; take.step0 = null; }
}

export function takeRanges(frames, sr, t0, step0, jumps) {
  const points = [{ at: 0, step: step0 }];
  for (const j of jumps) {
    const at = Math.round((j.time - t0) * sr);
    if (at < 0 || at >= frames) continue;
    if (at === points.at(-1).at) points.pop();
    points.push({ ...j, at });
  }
  // Only separate a lead-in from a loop when another pass actually starts.
  const cuts = points.filter((p, i) => !p.entry || points[i + 1]?.wrapped);
  const out = [];
  let group = 0;
  for (let i = 0; i < cuts.length; i++) {
    const { at: from, step, wrapped } = cuts[i];
    const to = cuts[i + 1]?.at ?? frames;
    if (step == null || to <= from) continue;
    const prior = out.at(-1);
    let mute = false;
    if (wrapped && prior) {
      // A stop within the first few milliseconds of a new pass must
      // not silence a full take. Keep the fragment available for editing.
      const fragment = to - from < Math.min(sr * 0.05, (prior.to - prior.from) / 4);
      if (fragment && !cuts[i + 1]?.wrapped) mute = true;
      else prior.mute = true;
    } else group++;
    out.push({ from, to, step, mute, group });
  }
  return out;
}

export function splitTake(buffer, t0, step0, jumps) {
  const sr = buffer.sampleRate;
  return takeRanges(buffer.length, sr, t0, step0, jumps).map(({ from, to, step, mute, group }) => {
    if (from === 0 && to === buffer.length) return { buffer, step, mute, group };
    const part = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: to - from, sampleRate: sr });
    for (let c = 0; c < buffer.numberOfChannels; c++) part.copyToChannel(buffer.getChannelData(c).subarray(from, to), c);
    return { buffer: part, step, mute, group };
  });
}
