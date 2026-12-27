import { clamp, h } from '../util.js';
import { icon } from './icons.js';

const HEIGHT = 26, MARGIN = 6;

// The tree may contain tens of thousands of samples. Keep keyboard and
// drag targets in the same flat order, then mount only the visible slice.
export function browserTree(tree, { expanded, toggle, load, starred, star, choose, navigate, escape }) {
  const space = h('div', { class: 'br-space', role: 'presentation' });
  const empty = h('p', { class: 'br-empty' });
  tree.append(space, empty);
  const mounted = new Map();
  let rows = [], selected = null, index = -1, serial = 0, playing;
  const id = (i) => 'br-row-' + serial + '-' + i;
  const active = () => rows[index];
  const page = () => Math.max(1, Math.floor(tree.clientHeight / HEIGHT));

  function paint(i, el) {
    const { node, path } = rows[i];
    const name = [node.label, node.detail, node.favorite && starred(node) && 'Starred'].filter(Boolean);
    el.setAttribute('aria-label', name.join(', '));
    el.setAttribute('aria-selected', String(index === i));
    el.classList.toggle('selected', index === i);
    el.classList.toggle('playing', path === playing);
    el.querySelector('.br-star')?.setAttribute('aria-pressed', String(starred(node)));
  }

  function create(i) {
    const { node, path, folder, open, level, pos, size } = rows[i];
    const drag = node.dragFile != null ? ['file', node.dragFile]
      : node.dragSample != null ? ['sample', node.dragSample]
      : node.dragPattern != null ? ['pattern', node.dragPattern]
      : node.dragAutomation != null ? ['automation', node.dragAutomation]
      : node.dragSound ? ['sound', node.dragSound]
      : node.dragEffect ? ['effect', node.dragEffect] : null;
    const btn = node.favorite && h('button', {
      class: 'br-star', tabIndex: -1, 'aria-label': 'Star ' + node.label, 'data-hint': 'Toggle favorite · *',
      onDblclick: (e) => e.stopPropagation(),
      onClick: (e) => {
        e.stopPropagation();
        tree.focus({ preventScroll: true });
        star(node);
        if (row.isConnected) paint(i, row);
      },
    }, icon('star'));
    const hint = node.hint || (folder ? node.label : node.onDbl ? 'Click to preview · double-click to add' : node.label);
    const row = h('div', {
      id: id(i), role: 'treeitem', 'aria-level': level, 'aria-posinset': pos, 'aria-setsize': size,
      'aria-expanded': folder ? String(open) : null, dataset: { path, hint },
      class: 'br-row' + (folder ? ' folder' : '') + (node.detail ? ' detailed' : ''),
      style: { top: i * HEIGHT + 'px', paddingLeft: 8 + Math.min(5, level - 1) * 13 + 'px' },
      draggable: !!drag,
      onClick: (e) => {
        select(i);
        tree.focus({ preventScroll: true });
        if (folder) toggle(path, e);
        else if (e.detail <= 1) choose(node, path, e);
      },
    },
    folder ? h('span', { class: 'br-caret' + (open ? ' open' : '') }, icon('chevronRight')) : h('span', { class: 'br-caret-pad' }),
    h('span', { class: 'br-ico', style: node.color ? { color: node.color } : null }, icon(node.icon)),
    h('span', { class: 'br-label', title: node.title ?? node.label }, node.label),
    node.detail && h('span', { class: 'br-detail', title: node.detail }, node.detail), btn);
    if (node.onDbl) row.addEventListener('dblclick', node.onDbl);
    if (node.onContext) row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      select(i);
      tree.focus({ preventScroll: true });
      node.onContext(e);
    });
    if (drag) row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/openstudio-' + drag[0], String(drag[1]));
      if (node.dragEffectPreset) e.dataTransfer.setData('text/openstudio-preset-' + node.dragEffect, node.dragEffectPreset);
      e.dataTransfer.effectAllowed = 'copy';
    });
    paint(i, row);
    return row;
  }

  function display() {
    const first = Math.max(0, Math.floor(tree.scrollTop / HEIGHT) - MARGIN);
    const end = Math.min(rows.length, first + page() + 2 * MARGIN + 2);
    for (const [i, el] of mounted) {
      if (i === index || (i >= first && i < end)) continue;
      el.remove();
      mounted.delete(i);
    }
    // Keep the active descendant in the accessibility tree even if the
    // user scrolls it out of sight, without changing the visible order.
    const place = (i, before) => {
      let el = mounted.get(i);
      if (!el) {
        el = create(i);
        mounted.set(i, el);
        space.insertBefore(el, before);
      }
      return el;
    };
    let before = index >= end ? place(index, null) : null;
    for (let i = end - 1; i >= first; i--) before = place(i, before);
    if (index >= 0 && index < first) place(index, before);
  }
  function select(i, browse = false) {
    if (!rows[i]) return;
    const prev = index;
    index = i;
    selected = active().path;
    if (mounted.has(prev)) paint(prev, mounted.get(prev));
    const y = i * HEIGHT;
    if (y < tree.scrollTop) tree.scrollTop = y;
    else if (y + HEIGHT > tree.scrollTop + tree.clientHeight) tree.scrollTop = y + HEIGHT - tree.clientHeight;
    display();
    paint(i, mounted.get(i));
    tree.setAttribute('aria-activedescendant', id(i));
    if (browse && prev !== i) navigate(active().node, selected);
  }

  function set(nodes, message, reset = false) {
    const scroll = reset ? 0 : tree.scrollTop;
    const previous = index;
    if (reset) selected = null;
    serial++;
    rows = [];
    index = -1;
    function append(list, parent, level) {
      const prefix = parent < 0 ? '' : rows[parent].path + '/';
      for (let j = 0; j < list.length; j++) {
        const node = list[j], i = rows.length;
        const path = node.path ?? node.favorite ?? node.lazy ?? prefix + node.label;
        const folder = !!node.children || !!node.lazy;
        const open = folder && expanded(path);
        rows.push({ node, path, parent, folder, open, level, pos: j + 1, size: list.length });
        if (selected === path) index = i;
        if (open) append(node.lazy ? load(node.lazy) : node.children, i, level + 1);
      }
    }
    append(nodes, -1, 1);
    mounted.clear();
    space.replaceChildren();
    space.style.height = rows.length * HEIGHT + 'px';
    empty.hidden = !!rows.length;
    empty.textContent = message;
    tree.scrollTop = scroll;
    if (!reset && index < 0 && previous >= 0 && rows.length && document.activeElement === tree) {
      select(Math.min(previous, rows.length - 1));
      return;
    }
    display();
    if (index < 0) tree.removeAttribute('aria-activedescendant');
    else tree.setAttribute('aria-activedescendant', id(index));
  }

  function match(direction = 1, fromStart = false) {
    const n = rows.length;
    let i = fromStart || index < 0 ? (direction === 1 ? -1 : n) : index;
    for (let j = 0; j < n; j++) {
      i = (i + direction + n) % n;
      if (!rows[i].folder) { select(i, true); return; }
    }
    if (n) select(0);
  }

  let prefix = '', typed = 0;
  tree.addEventListener('focus', () => { if (index < 0 && rows.length) select(Math.min(rows.length - 1, Math.ceil(tree.scrollTop / HEIGHT))); });
  tree.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const row = active();
    const move = (i) => select(clamp(i, 0, rows.length - 1), true);
    if (e.key === 'ArrowDown') move(index + 1);
    else if (e.key === 'ArrowUp') move(index - 1);
    else if (e.key === 'PageDown') move(index + page());
    else if (e.key === 'PageUp') move(index - page());
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(rows.length - 1);
    else if (e.key === 'ArrowRight') {
      if (row?.folder && !row.open) toggle(selected, e);
      else if (row && rows[index + 1]?.parent === index) move(index + 1);
    } else if (e.key === 'ArrowLeft') {
      if (row?.open) toggle(selected, e);
      else if (row?.parent >= 0) move(row.parent);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (row && !e.repeat) {
        if (row.folder) toggle(row.path, e);
        else {
          choose(row.node, row.path, e);
          if (e.key === 'Enter') row.node.onDbl?.(e);
        }
      }
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      if (row?.node.onContext) {
        select(index);
        const rect = mounted.get(index).getBoundingClientRect();
        row.node.onContext({ clientX: rect.left + 32, clientY: rect.bottom });
      }
    } else if (e.key === '*') {
      if (!e.repeat) mounted.get(index)?.querySelector('.br-star')?.click();
    } else if (e.key === 'F3') match(e.shiftKey ? -1 : 1);
    else if (e.key === 'Escape') escape();
    else if (e.key.length === 1) {
      const c = e.key.toLowerCase();
      prefix = performance.now() - typed < 800 && prefix !== c ? prefix + c : c;
      typed = performance.now();
      for (let i = 1; i <= rows.length; i++) {
        const j = (index + i) % rows.length;
        if (rows[j].node.label.toLowerCase().startsWith(prefix)) { move(j); break; }
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  tree.addEventListener('scroll', display, { passive: true });
  // Make room for the player without dragging a deliberately offscreen
  // selection back into view when the panel or window changes size.
  let height = tree.clientHeight;
  new ResizeObserver(() => {
    const end = (index + 1) * HEIGHT - tree.scrollTop;
    const shrink = tree.clientHeight < height;
    if (tree.clientHeight && shrink && index >= 0 && end > tree.clientHeight && end <= height + 1) select(index);
    else display();
    height = tree.clientHeight;
  }).observe(tree);
  return {
    set, match, active,
    folders() { return rows.filter((r) => r.folder).map((r) => r.path); },
    playing(path) {
      if (playing === path) return;
      playing = path;
      for (const [i, el] of mounted) el.classList.toggle('playing', rows[i].path === path);
    },
  };
}
