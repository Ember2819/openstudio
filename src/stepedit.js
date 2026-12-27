import { ROOT_NOTE } from './util.js';
import { checkStep } from './timeline.js';
import { MAX_EDIT_NOTES } from './notetools.js';

export const noteStep = (note) => Math.floor(note.s + 1e-6);

/**
 * Paint an inclusive range in a single pass over the notes, including off-grid
 * hits. Return null on a no-op so a right-drag can start over an empty step
 * without allocating a history frame. Keep unedited note identities intact.
 */
export function paintSteps(notes, from, to, on, root = ROOT_NOTE, remember = false) {
  const first = Math.min(from, to), last = Math.max(from, to);
  if (!Number.isInteger(first) || !Number.isInteger(last)) throw new RangeError('Steps must be integers');
  checkStep(first);
  checkStep(last + 1);
  if (on == null) on = !notes.some((n) => !n.m && noteStep(n) === from);
  if (!on) {
    const matches = (n) => noteStep(n) >= first && noteStep(n) <= last;
    if (!notes.some((n) => matches(n) && (!n.m || !remember))) return null;
    return remember
      ? notes.map((n) => !n.m && matches(n) ? { ...n, m: true } : n)
      : notes.filter((n) => !matches(n));
  }

  if (last - first >= MAX_EDIT_NOTES) throw new RangeError('Choose a smaller range of steps');
  // 0: empty, 1: only muted, 2: already playing. Don't unmute incidental
  // muted voices in a chord just because a brush passes over an active hit.
  const state = new Uint8Array(last - first + 1);
  let missing = state.length, muted = 0;
  for (const n of notes) {
    const i = noteStep(n) - first;
    if (i < 0 || i >= state.length || state[i] === 2) continue;
    if (state[i] === 0) { missing--; if (n.m) muted++; }
    else if (!n.m) muted--;
    state[i] = n.m ? 1 : 2;
  }
  if (!missing && !muted) return null;
  if (missing && missing + notes.length > MAX_EDIT_NOTES) throw new RangeError('This edit would create over a million notes. Choose a shorter range.');
  const next = !muted ? notes.slice() : notes.map((n) => {
    if (!n.m || state[noteStep(n) - first] !== 1) return n;
    const hit = { ...n };
    delete hit.m;
    return hit;
  });
  for (let i = 0; i < state.length; i++) {
    if (!state[i]) next.push({ p: root, s: first + i, l: 1, v: 0.78 });
  }
  return next;
}
