import { copyRows, moveChannels, pasteRows, routeChannels } from '../channelbatch.js';
import { h } from '../util.js';
import { showMenuBelow } from './menu.js';
import { showToast } from './toast.js';

/** One active channel for note input, an optional group for rack edits.
 * Keep temporary selection and copied rows out of project files. */
export function rackSelection(app, rows, scroll, header, reveal) {
  const { store } = app;
  const channels = () => store.project.channels;
  let session, anchor, active, clipboard, sweep;
  let ids = new Set();
  const list = (ch) => ch && !ids.has(ch.id) ? [ch.id] : [...ids];

  function refresh() {
    const focus = store.project.selected.channel;
    if (session !== store.session || focus !== active) {
      session = store.session;
      ids = new Set(focus == null ? [] : [focus]);
      anchor = active = focus;
      sweep = null;
    }
    for (const id of ids) if (!rows.has(id)) ids.delete(id);
    if (!ids.has(anchor)) anchor = active;
    for (const [id, row] of rows) {
      const on = ids.has(id);
      if (row.chosen === on) continue;
      row.chosen = on;
      row.row.classList.toggle('chosen', on);
      row.selector.setAttribute('aria-pressed', String(on));
      row.name.setAttribute('aria-pressed', String(on));
    }
    const title = ids.size > 1 ? ids.size + ' selected' : 'Channel';
    if (header.textContent !== title) header.textContent = title;
    header.disabled = !ids.size;
  }

  function publish(next, focus) {
    if (!next.size) return;
    ids = next;
    active = ids.has(focus) ? focus : [...ids].at(-1);
    store.selectChannel(active);
    refresh();
  }

  function span(a, b) {
    const all = channels();
    const lo = all.findIndex((c) => c.id === a), hi = all.findIndex((c) => c.id === b);
    return all.slice(Math.min(lo, hi), Math.max(lo, hi) + 1).map((ch) => ch.id);
  }

  function choose(id, e = {}) {
    if (e.shiftKey && anchor != null) return publish(new Set(span(anchor, id)), id);
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(ids);
      if (ids.has(id) && ids.size > 1) next.delete(id);
      else next.add(id);
      anchor = next.has(id) ? id : [...next].at(-1);
      publish(next, anchor);
    } else {
      anchor = id;
      publish(new Set([id]), id);
    }
  }

  function all() { publish(new Set(channels().map((ch) => ch.id)), active); }
  function focus(id) { if (ids.has(id)) publish(ids, id); else choose(id); }

  function sweepTo(e) {
    if (!sweep || e.pointerId !== sweep.pointerId) return;
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cr-row');
    const id = Number(row?.dataset.ch);
    if (!rows.has(id) || sweep.last === id) return;
    sweep.last = id;
    const next = new Set(sweep.base);
    for (const key of span(sweep.first, id)) {
      if (sweep.removing) next.delete(key); else next.add(key);
    }
    if (!next.size) next.add(id);
    publish(next, id);
  }

  function selector(id) {
    const btn = h('button', { class: 'cr-selector', 'data-hint': 'Select · drag for a range · right-drag to add or remove · double-click for all' });
    btn.addEventListener('pointerdown', (e) => {
      if (sweep || (e.button !== 0 && e.button !== 2)) return;
      e.preventDefault();
      const toggle = e.button === 2 || e.ctrlKey || e.metaKey;
      const first = e.shiftKey ? anchor : id;
      const base = toggle ? ids : new Set();
      sweep = { base, first, last: id, pointerId: e.pointerId, removing: base.has(id),
        restore: { ids, anchor, active, project: store.project } };
      btn.setPointerCapture(e.pointerId);
      choose(id, { shiftKey: e.shiftKey, ctrlKey: toggle });
    });
    btn.addEventListener('pointermove', sweepTo);
    btn.addEventListener('pointerup', (e) => { sweepTo(e); if (e.pointerId === sweep?.pointerId) sweep = null; });
    const cancel = (e) => {
      if (e.pointerId !== sweep?.pointerId) return;
      const old = sweep.restore;
      sweep = null;
      if (store.project !== old.project) return;
      anchor = old.anchor;
      publish(old.ids, old.active);
    };
    btn.addEventListener('lostpointercapture', cancel);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => { if (e.detail === 0) choose(id, e); });
    btn.addEventListener('dblclick', all);
    return btn;
  }

  function move(direction, ch) {
    const keep = scroll.contains(document.activeElement);
    if (moveChannels(store, list(ch), direction)) {
      if (keep && !scroll.contains(document.activeElement)) scroll.focus({ preventScroll: true });
      reveal();
    }
  }

  function route(mode, track, ch) {
    try {
      const routes = routeChannels(store, list(ch), mode, track, mode === 'free');
      const label = routes.length === 1 ? store.channel(routes[0].channel).name : routes.length + ' channels';
      const dest = routes.length === 1 || mode === 'together' ? store.project.mixer[routes[0].mixer].name
        : routes.length > 6 ? routes.length + ' mixer inserts' : 'inserts ' + routes.map((r) => r.mixer).join(', ');
      showToast(label + ' → ' + dest);
      return true;
    } catch (err) { showToast(err.message); return false; }
  }

  function clip(action) {
    try {
      if (action === 'paste') {
        const count = pasteRows(store, list(), clipboard);
        showToast('Pasted ' + count + (count === 1 ? ' note' : ' notes'));
      } else {
        clipboard = copyRows(store, list(), action === 'cut');
        showToast((action === 'cut' ? 'Cut ' : 'Copied ') + ids.size + (ids.size === 1 ? ' row' : ' rows'));
      }
    } catch (err) { showToast(err.message); }
  }

  function routedTo(track) {
    const matches = channels().filter((ch) => ch.mixer === track);
    if (!matches.length) return showToast('No rack channels are routed directly here.');
    anchor = matches[0].id;
    publish(new Set(matches.map((ch) => ch.id)), anchor);
    const win = app.wm.get('rack');
    if (win.collapsed) win.toggleCollapse();
    win.show();
    scroll.focus({ preventScroll: true });
    reveal();
  }

  const commands = () => [
    { label: 'Choose channels', submenu: () => channels().map((ch) => ({
      label: ch.name, swatch: ch.color, checked: ids.has(ch.id), action: () => { choose(ch.id, { ctrlKey: true }); reveal(); },
    })) },
    { label: 'Select all channels', shortcut: 'Ctrl+A', action: all },
    { label: 'Keep only the active channel', shortcut: 'Escape', disabled: ids.size <= 1, action: () => choose(active) },
    { separator: true },
    { label: 'Copy rows', shortcut: 'Ctrl+C', action: () => clip('copy') },
    { label: 'Cut rows', shortcut: 'Ctrl+X', action: () => clip('cut') },
    { label: 'Paste rows', shortcut: 'Ctrl+V', disabled: !clipboard, action: () => clip('paste') },
    { separator: true },
    { label: 'Move up', shortcut: 'Alt+↑', disabled: ids.has(channels()[0]?.id), action: () => move(-1) },
    { label: 'Move down', shortcut: 'Alt+↓', disabled: ids.has(channels().at(-1)?.id), action: () => move(1) },
    { separator: true },
    { label: 'Route to free mixer inserts', shortcut: 'Ctrl+L', action: () => route('free') },
  ];
  header.addEventListener('click', () => showMenuBelow(header, commands()));

  function shortcut(e) {
    if (e.isComposing || e.target.closest('input, select, textarea')) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const action = { c: 'copy', x: 'cut', v: 'paste' }[key];
    if (ctrl && !e.altKey && !e.shiftKey && key === 'a') all();
    else if (ctrl && !e.altKey && !e.shiftKey && action) { if (!e.repeat) clip(action); }
    else if (ctrl && !e.altKey && !e.shiftKey && key === 'l') { if (!e.repeat) route('free'); }
    else if (key === 'escape' && ids.size > 1) choose(active);
    else return false;
    return true;
  }

  return {
    refresh, choose, focus, list, move, route, selector, commands, routedTo, shortcut,
    select(chosen, primary) { anchor = primary; publish(new Set(chosen), primary); },
  };
}
