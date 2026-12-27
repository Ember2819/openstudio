// Step arithmetic uses a 1e-6 tolerance. Keep enough precision to distinguish
// adjacent steps and their fractional positions, even after adding an offset.
export const MAX_STEP = 2 ** 31 - 1;

export function checkStep(step) {
  if (!Number.isFinite(step) || step < 0 || step > MAX_STEP) throw new RangeError('Position outside the timeline range (0–' + MAX_STEP + ' steps)');
  return step;
}

export function checkClipTime(c) {
  checkStep(c.start);
  checkStep(c.offset ?? 0);
  if (!(c.len > 0)) throw new RangeError('A playlist clip needs a positive length in steps');
  checkStep(c.start + c.len);
}

/** Check imported and computed positions before they reach the scheduler. */
export function checkTimeline(store) {
  const p = store.project;
  if (p.loop) { checkStep(p.loop.start); checkStep(p.loop.end); }
  for (const m of p.markers) checkStep(m.step);
  for (const a of p.automations) {
    checkStep(a.len);
    for (const pt of a.points) checkStep(pt.x);
  }
  for (const c of p.playlist.clips) checkClipTime(c);
  for (const pat of p.patterns) {
    checkStep(pat.bars * store.barSteps);
    for (const list of Object.values(pat.notes)) for (const n of list) {
      checkStep(n.s);
      checkStep(n.s + n.l);
      if (!(n.l > 0)) throw new RangeError('A note needs a positive length in steps');
    }
  }
}
