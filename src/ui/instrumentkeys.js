import { clamp, h, isBlackKey, MAX_PITCH, noteName } from '../util.js';
import { icon } from './icons.js';

const source = 'instrument-keys';

/** Keep keyboard input and recording identical to the piano roll.
 * Pointer height controls velocity. Sliding onto a new key presses it
 * before lifting the previous one, so a mono patch can play legato. */
export function instrumentKeys(app, ch, memory) {
  const { input, store } = app;
  const held = new Map(), pointers = new Set(), buttons = new Map();
  const keys = h('div', { class: 'inst-keys', role: 'group', 'aria-label': 'Playable keyboard' });
  const lower = h('button', { class: 'tbtn', 'data-hint': 'Show a lower octave', onClick: () => shift(-1) }, icon('chevronRight'));
  const higher = h('button', { class: 'tbtn', 'data-hint': 'Show a higher octave', onClick: () => shift(1) }, icon('chevronRight'));
  const el = h('div', { class: 'inst-manual' },
    h('div', { class: 'inst-octave' }, h('span', {}, 'Octave'), lower, higher), keys);
  let octaves, first, last, cursor = ch.rootPitch ?? 60;
  let timer;

  function up(id) {
    const hit = held.get(id);
    if (held.delete(id)) input.noteOff(hit.key);
  }
  function down(id, note, velocity) {
    if (!buttons.has(note) || store.selectedChannel !== ch) return;
    const old = held.get(id);
    if (old?.note === note) return;
    const key = `${source}:${id}:${note}`;
    held.set(id, { note, key });
    input.noteOn(key, note, velocity, source);
    if (old) input.noteOff(old.key);
  }
  function stop() {
    clearTimeout(timer);
    pointers.clear();
    for (const id of held.keys()) up(id);
  }

  function select(note, focus) {
    if (buttons.has(cursor)) buttons.get(cursor).tabIndex = -1;
    cursor = clamp(note, first, last);
    const key = buttons.get(cursor);
    key.tabIndex = 0;
    if (focus) key.focus({ preventScroll: true });
  }
  function draw(start) {
    const focused = keys.contains(document.activeElement);
    stop();
    buttons.clear();
    keys.replaceChildren();
    first = clamp(start, 0, 11 - octaves) * 12;
    last = Math.min(MAX_PITCH, first + octaves * 12);
    memory.set(ch.id, first / 12);
    lower.disabled = first === 0;
    higher.disabled = last === MAX_PITCH;
    let count = 0;
    for (let p = first; p <= last; p++) {
      const black = isBlackKey(p);
      const key = h('button', {
        class: 'inst-key' + (black ? ' sharp' : ''), tabIndex: -1, 'data-note': p,
        'aria-label': noteName(p), 'aria-pressed': String(input.pressed(p)),
        'data-hint': noteName(p) + ' · Press lower for more velocity · Records when Notes is armed',
      }, p % 12 === 0 ? noteName(p) : '');
      if (black) key.style.setProperty('--after', count);
      else count++;
      buttons.set(p, key);
      keys.append(key);
    }
    keys.style.setProperty('--whites', count);
    select(cursor, focused);
  }
  function shift(by) {
    const start = clamp(first / 12 + by, 0, 11 - octaves);
    if (start * 12 === first) return;
    cursor += start * 12 - first;
    draw(start);
  }
  function resize() {
    const width = keys.clientWidth;
    if (!width) return;
    const count = clamp(Math.floor(width / 148), 2, 6);
    if (count === octaves) return;
    const start = octaves ? Math.floor((first + last) / 24) - Math.floor(count / 2)
      : memory.get(ch.id) ?? Math.floor(cursor / 12) - Math.floor(count / 2);
    octaves = count;
    draw(start);
  }

  const pitch = (key) => Number(key?.dataset.note);
  function press(e, key) {
    if (!key || key.parentElement !== keys) { up(e.pointerId); return; }
    const rect = key.getBoundingClientRect();
    down(e.pointerId, pitch(key), clamp(0.2 + 0.8 * (e.clientY - rect.top) / rect.height, 0.2, 1));
  }
  keys.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !buttons.has(pitch(e.target))) return;
    e.preventDefault();
    select(pitch(e.target), true);
    keys.setPointerCapture(e.pointerId);
    pointers.add(e.pointerId);
    press(e, e.target);
  });
  keys.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) press(e, document.elementFromPoint(e.clientX, e.clientY));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) keys.addEventListener(type, (e) => {
    if (pointers.delete(e.pointerId)) up(e.pointerId);
  });

  keys.addEventListener('focusin', (e) => {
    const p = pitch(e.target);
    if (buttons.has(p) && p !== cursor) select(p, false);
  });
  keys.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 12, ArrowDown: -12 }[e.key];
    if (delta) select(cursor + delta, true);
    else if (e.key === 'Home' || e.key === 'End') select(e.key === 'Home' ? first : last, true);
    else if (e.key === 'PageUp' || e.key === 'PageDown') shift(e.key === 'PageUp' ? 1 : -1);
    else if (e.key === 'Enter' || e.key === ' ') {
      if (!e.repeat) down(e.key, cursor, 0.8);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  keys.addEventListener('keyup', (e) => up(e.key));
  keys.addEventListener('focusout', () => { up(' '); up('Enter'); });
  keys.addEventListener('click', (e) => {
    if (e.detail !== 0 || !buttons.has(pitch(e.target))) return;
    clearTimeout(timer);
    down('activate', pitch(e.target), 0.8);
    timer = setTimeout(() => up('activate'), 350);
  });

  const off = app.on('keyboardNote', ({ pitch, on }) => buttons.get(pitch)?.setAttribute('aria-pressed', String(on)));
  const observer = new ResizeObserver(resize);
  observer.observe(keys);
  window.addEventListener('blur', stop);
  return {
    el, resize, stop,
    dispose() {
      stop();
      off();
      observer.disconnect();
      window.removeEventListener('blur', stop);
    },
  };
}
