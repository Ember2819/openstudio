// The parts of the mixer window (src/ui/mixer.js) that need no DOM: undo gating, which tracks carry sound, fader drag
// maths and meter ballistics. Kept apart so the Node tests can cover them.

/** Fader position (0..1) for a dB value — the inverse of faderToGain. */
export function dbToFader(db) {
  const g = Math.pow(10, db / 20);
  return g >= 1 ? 0.8 + (db / 6) * 0.2 : 0.8 * Math.pow(g, 1 / 2.5);
}

const lastStep = new WeakMap(); // store -> { gate, top }: the newest step a gate took (one snapshot kept alive, not one per gate)

/**
 * One undo step per gesture, and none for a gesture that changes nothing (a click on a fader, a key at an end stop).
 * Call arm() when a gesture starts, or burst() for each key press / wheel notch (a burst is one step until it pauses
 * for `gap` ms), and commit() right before every change: the first commit after arming takes the checkpoint. If the
 * undo history moved meanwhile (an undo, or another edit), the next change takes a new step rather than going unrecorded.
 */
export function undoGate(store, { gap = 600, now = () => performance.now() } = {}) {
  let armed = false;
  let last = -Infinity;
  const self = {};
  const top = () => store.undoStack?.[store.undoStack.length - 1];
  const mineOnTop = () => { const l = lastStep.get(store); return l?.gate === self && l.top === top(); };
  return {
    arm() { armed = true; },
    burst() {
      const t = now();
      if (t - last > gap) armed = true;
      last = t;
    },
    commit() {
      if (!armed && mineOnTop()) return;
      armed = false;
      store.checkpoint();
      lastStep.set(store, { gate: self, top: top() });
    },
    get armed() { return armed; },
  };
}

/**
 * Mixer tracks that can carry sound: the master; inserts a channel, a playlist track with audio clips or the input
 * monitor plays into; and every track those send to, so a bus fed only by sends lights up and meters too.
 */
export function fedTracks(project, extra = []) {
  const n = project.mixer.length;
  const fed = new Set([0]);
  const todo = [];
  const add = (i) => {
    if (!Number.isInteger(i) || i <= 0 || i >= n || fed.has(i)) return;
    fed.add(i);
    todo.push(i);
  };
  for (const c of project.channels) {
    add(c.mixer);
    for (const pad of c.pads ?? []) if (pad.layers.length) add(pad.mixer);
  }
  const tracks = project.playlist?.tracks;
  if (tracks) for (const c of project.playlist.clips) if (c.type === 'audio') add(tracks[c.track]?.mixer);
  for (const i of extra) add(i);
  while (todo.length) {
    const sends = project.mixer[todo.pop()].sends;
    if (sends) for (const d in sends) add(Number(d));
  }
  return fed;
}

/**
 * A relative fader drag: the level follows the pointer from where it was grabbed (clicking never makes it jump),
 * 0.2x as fast with Shift. Pressing or releasing Shift mid-drag re-anchors, so the fader never jumps either.
 * `anchor` is { y, vol, h (fader travel in px), fine }. Returns the anchor to keep and the new level (unclamped).
 */
export function faderDrag(anchor, y, fine, vol) {
  if (fine !== anchor.fine) anchor = { ...anchor, y, vol, fine };
  return { anchor, vol: anchor.vol + ((anchor.y - y) / anchor.h) * (fine ? 0.2 : 1) };
}

/**
 * The "Add send" menu: every free destination (items carry their track as `d`). A long list is split into submenus of
 * 25, so inserts past the first screenful stay reachable.
 */
export function sendMenu(items, { flat = 30, size = 25 } = {}) {
  if (items.length <= flat) return items;
  const out = [];
  for (let k = 0; k < items.length; k += size) {
    const part = items.slice(k, k + size);
    out.push({ label: `Inserts ${part[0].d}–${part[part.length - 1].d}`, submenu: part });
  }
  return out;
}

// ------------------------------------------------------------------ meters
export const METER_HOLD_MS = 1500;
export const meterState = () => ({ level: [0, 0], hold: [0, 0], holdAt: [0, 0], clip: false });
/** Height (0..1) a linear level reaches on the meter's -60..+6 dB scale. */
export const meterFraction = (v) => Math.min(1, Math.max(0, (20 * Math.log10(Math.max(v, 0.00001)) + 60) / 66));

/** Advance a meter by one frame: fast attack, smooth release, a peak hold that stays put for 1.5 s, a latched clip. */
export function stepMeter(st, levels, now) {
  for (let c = 0; c < 2; c++) {
    const lin = levels[c] || 0;
    const target = Math.min(1.25, lin);
    st.level[c] = target > st.level[c] ? target : st.level[c] * 0.88;
    if (lin >= st.hold[c]) { st.hold[c] = lin; st.holdAt[c] = now; } else if (now - st.holdAt[c] > METER_HOLD_MS) st.hold[c] *= 0.94;
    if (lin > 1) st.clip = true;
  }
}

/** Nothing left to show: the bars and holds have fallen off the bottom of the scale. */
export const meterQuiet = (st) => st.level[0] < 0.0005 && st.level[1] < 0.0005 && st.hold[0] <= 0.001 && st.hold[1] <= 0.001;

export const METER_FRAME = 7;
/**
 * What a meter shows, in whole pixels, written into `out` (length METER_FRAME): [0, 1] lit height in device pixels,
 * [2, 3] the hold line's row in CSS pixels (-1: none), [4, 5] whether the hold is over 0 dB, [6] the clip latch.
 * Two equal frames draw the same pixels, so a redraw can be skipped. Returns whether `out` changed.
 */
export function meterFrame(st, cssH, devH, out) {
  let changed = false;
  const put = (k, v) => { if (out[k] !== v) { out[k] = v; changed = true; } };
  for (let c = 0; c < 2; c++) {
    put(c, Math.round(meterFraction(st.level[c]) * devH));
    const hold = st.hold[c];
    put(2 + c, hold > 0.001 ? Math.round(cssH - meterFraction(hold) * cssH) : -1);
    put(4 + c, hold > 1 ? 1 : 0);
  }
  put(6, st.clip ? 1 : 0);
  return changed;
}
