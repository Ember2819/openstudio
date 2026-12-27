import { noteName } from '../util.js';
import { showMenu } from './menu.js';

// On-screen keys use the same note lifetime and recording path as a keyboard
// or MIDI controller. Each finger owns its own key, even at unison.
export function installPianoKeys({ app, win, keys, grid, root, S, notes, pitchAt, invalidate }) {
  const held = new Map(), auditioning = new Map();
  const { input, store, engine } = app;
  const source = 'piano-roll';
  const key = (id) => `${source}:${id}`;
  const pitch = (e) => pitchAt(e.clientY - keys.getBoundingClientRect().top + grid.scrollTop);

  function sound(e) {
    const next = pitch(e);
    if (held.get(e.pointerId) === next) return;
    held.set(e.pointerId, next);
    input.noteOn(key(e.pointerId), next, 0.8, source);
  }
  function release(e) {
    if (held.delete(e.pointerId)) input.noteOff(key(e.pointerId));
  }
  function releasePreviews() {
    for (const { voice, timer } of auditioning.values()) {
      clearTimeout(timer);
      voice?.release(engine.ctx.currentTime);
    }
    auditioning.clear();
  }
  function stop() {
    for (const id of held.keys()) input.noteOff(key(id));
    held.clear();
    releasePreviews();
    invalidate();
  }
  function preview(ch, pitch, vel, keepOthers = false) {
    if (!keepOthers) releasePreviews();
    const last = auditioning.get(pitch);
    if (last) { clearTimeout(last.timer); last.voice?.release(engine.ctx.currentTime); }
    const voice = engine.preview(ch, pitch, vel, 0.35);
    const timer = setTimeout(() => { auditioning.delete(pitch); invalidate(); }, 350);
    auditioning.set(pitch, { voice, timer });
    invalidate();
  }

  keys.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !store.selectedChannel) return;
    e.preventDefault();
    root.focus({ preventScroll: true });
    keys.setPointerCapture(e.pointerId);
    sound(e);
  });
  keys.addEventListener('pointermove', (e) => {
    if (held.has(e.pointerId)) sound(e);
  });
  keys.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const p = pitch(e);
    const select = (add) => {
      if (!add) S.selection.clear();
      for (const n of notes()) if (n.p === p) S.selection.add(n);
      root.focus({ preventScroll: true });
      invalidate();
    };
    const empty = !notes().some((n) => n.p === p);
    showMenu([
      { label: `Select all ${noteName(p)} notes`, disabled: empty, action: () => select(false) },
      { label: 'Add pitch to selection', disabled: empty, action: () => select(true) },
    ], e.clientX, e.clientY);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) keys.addEventListener(type, release);
  keys.addEventListener('wheel', (e) => { grid.scrollTop += e.deltaY; }, { passive: true });
  for (const type of ['selection', 'project']) store.on(type, stop);
  window.addEventListener('blur', stop);
  win.on('hide', stop);
  return { preview, pressed: (p) => auditioning.has(p) || S.pressed.has(p) };
}
