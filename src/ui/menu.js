import { h } from '../util.js';
import { icon } from './icons.js';

const levels = [];
let trigger, previousFocus, onClose, switchMenu;
let sequence = 0;
let prefix = '', lastKey = 0;

export const isMenuOpen = () => levels.length > 0;

function removeAfter(count) {
  prefix = '';
  while (levels.length > count) {
    const { menu, parent } = levels.pop();
    menu.remove();
    if (parent) {
      parent.classList.remove('open');
      parent.setAttribute('aria-expanded', 'false');
      parent.removeAttribute('aria-controls');
    }
  }
}

function outside(e) {
  if (!levels.some(({ menu }) => menu.contains(e.target))) closeMenus();
}

export function closeMenus() {
  if (!levels.length) return;
  const restore = levels.some(({ menu }) => menu.contains(document.activeElement));
  removeAfter(0);
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('keydown', navigate, true);
  window.removeEventListener('blur', closeMenus);
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
  }
  const callback = onClose, focus = previousFocus;
  onClose = switchMenu = trigger = previousFocus = null;
  if (restore && focus?.isConnected) focus.focus({ preventScroll: true });
  callback?.();
}

function activate(level, row, keyboard) {
  if (!row) return;
  if (row !== level.active) level.active?.classList.remove('kbd');
  level.active = row;
  row.classList.toggle('kbd', keyboard);
  row.focus({ preventScroll: true });
  if (keyboard) row.scrollIntoView({ block: 'nearest' });
}

function back() {
  if (levels.length === 1) { closeMenus(); return; }
  const { parent } = levels.at(-1);
  removeAfter(levels.length - 1);
  activate(levels.at(-1), parent, true);
}

/** Move actual keyboard focus as the highlight traverses nested menus. */
function navigate(e) {
  if (e.key === 'Tab') { closeMenus(); return; }
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  const { key } = e;
  const level = levels.at(-1);
  const { rows, active } = level;
  const i = rows.indexOf(active);
  const consume = () => { e.preventDefault(); e.stopPropagation(); };
  if (key.length === 1 && key !== ' ') {
    consume();
    const c = key.toLowerCase();
    const recent = e.timeStamp - lastKey <= 700;
    const repeated = recent && prefix === c;
    prefix = recent && !repeated ? prefix + c : c;
    lastKey = e.timeStamp;
    // Cycle on repeated initials. A longer prefix can match the current row.
    for (let j = 0; j < rows.length; j++) {
      const k = (i + j + (prefix.length === 1 ? 1 : 0) + rows.length) % rows.length;
      if (rows[k].querySelector('.m-label').textContent.toLowerCase().startsWith(prefix)) {
        activate(level, rows[k], true);
        break;
      }
    }
    return;
  }
  prefix = '';
  if (key === 'Escape') { consume(); back(); return; }
  if (key === 'ArrowLeft') {
    consume();
    if (levels.length > 1) back();
    else switchMenu?.(-1);
    return;
  }
  if (key === 'ArrowRight' || key === 'Enter' || key === ' ') {
    consume();
    if (!active && rows.length) activate(level, rows[0], true);
    else if (active?.hasAttribute('aria-haspopup')) level.openChild(active, true);
    else if (key === 'ArrowRight') switchMenu?.(1);
    else if (!e.repeat) active?.click();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
  consume();
  if (!rows.length) return;
  const next = { Home: 0, End: rows.length - 1, ArrowDown: i + 1, ArrowUp: i < 0 ? -1 : i - 1 };
  activate(level, rows[(next[key] + rows.length) % rows.length], true);
}

function place(el, x, y, alignRightOf = null) {
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = x;
  if (left + r.width > vw - 4) left = alignRightOf != null ? alignRightOf - r.width : vw - r.width - 4;
  el.style.left = `${Math.max(4, Math.min(left, vw - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, vh - r.height - 4))}px`;
}

function build(items, parent = null) {
  const depth = levels.length;
  const menu = h('div', { class: 'menu', role: 'menu', tabIndex: -1, id: `studio-menu-${++sequence}` });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  const children = new Map();
  const level = { menu, parent, rows: [], active: null, openChild };
  levels.push(level);
  function openChild(row, keyboard) {
    if (!children.has(row)) return;
    const submenu = children.get(row);
    if (levels[depth + 1]?.parent !== row) {
      removeAfter(depth + 1);
      const nested = build(typeof submenu === 'function' ? submenu() : submenu, row);
      row.classList.add('open');
      row.setAttribute('aria-expanded', 'true');
      row.setAttribute('aria-controls', nested.menu.id);
      nested.menu.setAttribute('aria-label', row.querySelector('.m-label').textContent);
      const r = row.getBoundingClientRect();
      place(nested.menu, r.right - 2, r.top - 4, r.left + 2);
    }
    const child = levels[depth + 1];
    if (keyboard) {
      if (child.rows.length) activate(child, child.rows[0], true);
      else child.menu.focus({ preventScroll: true });
    }
  }
  for (const it of items) {
    if (it.separator) { menu.append(h('div', { class: 'menu-sep', role: 'separator' })); continue; }
    if (it.title) { menu.append(h('div', { class: 'menu-title' }, it.title)); continue; }
    const row = h('div', {
      class: `menu-item${it.disabled ? ' disabled' : ''}`, tabIndex: -1, 'data-hint': it.hint,
      role: it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem',
      'aria-checked': it.checked !== undefined ? String(!!it.checked) : null,
      'aria-disabled': it.disabled ? 'true' : null,
      'aria-haspopup': it.submenu ? 'menu' : null,
      'aria-expanded': it.submenu ? 'false' : null,
    },
      h('span', { class: 'm-check', 'aria-hidden': 'true' }, it.checked ? '✓' : ''),
      it.swatch ? h('span', { class: 'm-swatch', style: { background: it.swatch } }) : null,
      h('span', { class: 'm-label' }, it.label),
      it.shortcut ? h('span', { class: 'm-short' }, it.shortcut) : null,
      it.submenu ? icon('chevronRight', 'm-arrow') : null);
    menu.append(row);
    // Disabled commands stay discoverable to keyboard users. In particular,
    // an unavailable Undo must never make Clear the first command in Edit.
    level.rows.push(row);
    if (it.submenu && !it.disabled) children.set(row, it.submenu);
    row.addEventListener('pointerenter', () => {
      if (levels[depth + 1]?.parent !== row) removeAfter(depth + 1);
      activate(level, row, false);
      openChild(row, false);
    });
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      if (it.disabled) return;
      if (it.submenu) { openChild(row, true); return; }
      closeMenus();
      it.action?.();
    });
  }
  document.getElementById('overlay-root').append(menu);
  return level;
}

/** items: [{label, shortcut, action, disabled, checked, separator, title, submenu, swatch}] */
export function showMenu(items, x, y, options = {}) {
  closeMenus();
  previousFocus = document.activeElement;
  trigger = options.trigger;
  onClose = options.onClose;
  switchMenu = options.onSwitch;
  const level = build(items);
  const { menu } = level;
  if (trigger) {
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', menu.id);
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label') || trigger.textContent.trim());
  }
  place(menu, x, y);
  const keyboard = options.keyboard ?? (!!trigger && trigger === previousFocus && trigger.matches(':focus-visible'));
  const initial = options.last ? level.rows.at(-1) : level.rows[0];
  if (initial) activate(level, initial, keyboard);
  else menu.focus({ preventScroll: true });
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', navigate, true);
  window.addEventListener('blur', closeMenus);
  return menu;
}

export function showMenuBelow(el, items, opts) {
  const r = el.getBoundingClientRect();
  return showMenu(items, r.left, r.bottom + 1, { trigger: el, ...opts });
}
