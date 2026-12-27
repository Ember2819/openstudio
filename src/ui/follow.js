import { h } from '../util.js';
import { keymap } from '../keymap.js';
import { showMenuBelow } from './menu.js';
import { icon } from './icons.js';

const KEY = 'openstudio.follow';
const labels = { page: 'Page at the edge', continuous: 'Continuous scrolling', off: 'Off' };

/** One preference across the timeline editors. Moving the view by hand while
 * playing suspends it until the transport stops or Follow is turned back on. */
export function createFollow(transport) {
  let mode = 'page', last = 'page', paused = false;
  try {
    const saved = localStorage.getItem(KEY);
    if (Object.hasOwn(labels, saved)) mode = saved;
  } catch { /* session only */ }
  const controls = [];
  const active = () => mode !== 'off' && !paused;
  function refresh() {
    const shortcut = keymap.label('follow');
    const state = paused ? 'Paused while editing' : labels[mode];
    for (const b of controls) {
      b.setAttribute('aria-pressed', String(active()));
      b.classList.toggle('on', active());
      b.classList.toggle('suspended', paused);
      b.dataset.hint = `Follow playback${shortcut ? ' (' + shortcut + ')' : ''} · ${state} · Right-click for scrolling options`;
    }
  }
  function set(next) {
    if (mode !== 'off') last = mode;
    mode = next;
    paused = false;
    try { localStorage.setItem(KEY, mode); } catch { /* session only */ }
    refresh();
  }
  function suspend() {
    if (!transport.playing || !active()) return;
    paused = true;
    refresh();
  }
  function toggle() { set(active() ? 'off' : mode === 'off' ? last : mode); }
  function menu() {
    return [
      ...(paused ? [{ label: 'Resume following', action: toggle }, { separator: true }] : []),
      ...Object.entries(labels).map(([id, label]) => ({ label, checked: mode === id, action: () => set(id) })),
    ];
  }
  function button() {
    const el = h('button', { class: 'tl-follow', 'aria-label': 'Follow playback', onClick: toggle,
      onContextmenu: (e) => { e.preventDefault(); showMenuBelow(el, menu()); },
    }, icon('follow'), h('span', {}, 'Follow'));
    controls.push(el);
    refresh();
    return el;
  }
  function watch(host, target) {
    host.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.osb-x') || e.target.closest(target)) suspend();
    }, true);
    host.addEventListener('wheel', (e) => {
      if (e.deltaX || e.shiftKey || e.target.closest('.osb-x')) suspend();
    }, { passive: true });
  }
  function move(scroller, position, width) {
    if (!active() || !width) return;
    const x = position - scroller.scrollLeft;
    if (mode === 'continuous') {
      const left = Math.max(0, Math.round(position - width / 2));
      if (scroller.scrollLeft !== left) scroller.scrollLeft = left;
    } else if (x > width - 30 || x < 0) scroller.scrollLeft = Math.max(0, position - Math.min(60, width / 2));
  }
  keymap.on('change', refresh);
  transport.on('change', () => {
    if (!transport.playing && paused) { paused = false; refresh(); }
  });
  return { active, toggle, menu, button, suspend, watch, move, get mode() { return mode; } };
}
