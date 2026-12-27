import { clamp, h } from '../util.js';
import { TITLE_H as TITLE } from './windows.js';

const GAP = 6;
const KEY = 'openstudio.rack-split';

export const rackRowHeight = (height) => height < 550 ? 25 : height < 625 ? 29 : height < 765 ? 32 : 36;
const available = (height) => Math.max(0, height - GAP);
function limits(height, graph) {
  const max = Math.max(TITLE, available(height) - 260);
  return { min: Math.min(max, graph ? 190 : 140), max };
}

// Default rack and arrangement stay docked until the user detaches a window.
// A divider position is relative to the desktop, independent of screen size.
export function workspaceRects(width, height, channels, rackOpen, playlistOpen, collapsed = false, graph = false, options = {}) {
  const { split, playlistCollapsed, welcome } = options;
  const { min, max } = limits(height, graph);
  const room = available(height);
  const natural = TITLE + 24 + 6 + Math.max(4, channels) * rackRowHeight(height) + (graph ? 88 : 0) + (welcome ? 34 : 0);
  const desired = Number.isFinite(split) ? Math.round(room * split) : Math.min(natural, Math.round(room * (graph ? 0.6 : 0.5)));
  let rackHeight = clamp(desired, min, max);
  if (!playlistOpen) rackHeight = height;
  else if (playlistCollapsed) rackHeight = room - TITLE;
  if (collapsed) rackHeight = TITLE;
  const top = !rackOpen ? 0 : playlistCollapsed ? height - TITLE : rackHeight + GAP;
  return {
    rack: { x: 0, y: 0, w: width, h: rackHeight },
    playlist: { x: 0, y: top, w: width, h: height - top },
  };
}

export function installWorkspace({ store, wm }) {
  const rack = wm.get('rack'), playlist = wm.get('playlist');
  let graph = false, split = null, welcome = false;
  try {
    const saved = Number(localStorage.getItem(KEY));
    if (saved > 0 && saved < 1) split = saved;
  } catch { /* temporary session */ }
  const divider = h('div', {
    class: 'workspace-divider', role: 'separator', tabIndex: 0,
    'aria-label': 'Channel rack height', 'aria-orientation': 'horizontal',
    'data-hint': 'Drag to resize the rack and playlist · Double-click to fit channels',
  });
  wm.desktop.append(divider);
  const layout = () => {
    const automatic = rack.autoPlace && playlist.autoPlace;
    for (const win of [rack, playlist]) win.el.classList.toggle('auto-place', automatic);
    divider.hidden = !automatic || !rack.visible || !playlist.visible || rack.collapsed || playlist.collapsed ||
      rack.maximized || playlist.maximized;
    const { clientWidth: w, clientHeight: height } = wm.desktop;
    rack.el.style.setProperty('--rack-row', rackRowHeight(height) + 'px');
    if (wm.tiling || !automatic || !w || !height) return;
    const rects = workspaceRects(w, height, store.project.channels.length, rack.visible, playlist.visible, rack.collapsed, graph,
      { split, playlistCollapsed: playlist.collapsed, welcome });
    for (const win of [rack, playlist]) {
      const r = rects[win.id];
      win.setRect(r.x, r.y, r.w, r.h);
    }
    if (!divider.hidden) {
      const { min, max } = limits(height, graph);
      divider.style.top = rects.rack.h + 'px';
      divider.style.height = GAP + 'px';
      divider.setAttribute('aria-valuemin', min);
      divider.setAttribute('aria-valuemax', max);
      divider.setAttribute('aria-valuenow', rects.rack.h);
    }
  };
  const save = () => {
    try {
      if (split == null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(split));
    } catch { /* still usable for this session */ }
  };
  const setHeight = (value) => {
    const { clientHeight } = wm.desktop;
    const { min, max } = limits(clientHeight, graph);
    split = value == null ? null : clamp(value, min, max) / Math.max(1, available(clientHeight));
    layout();
  };
  let drag;
  divider.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    divider.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, top: rack.h, y: e.clientY };
    divider.classList.add('dragging');
  });
  divider.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (!drag.moved && e.clientY === drag.y) return;
    drag.moved = true;
    setHeight(drag.top + e.clientY - drag.y);
  });
  divider.addEventListener('lostpointercapture', () => {
    drag = null;
    divider.classList.remove('dragging');
    save();
  });
  divider.addEventListener('dblclick', () => { setHeight(null); save(); });
  divider.addEventListener('keydown', (e) => {
    const jump = e.shiftKey ? 5 : rackRowHeight(wm.desktop.clientHeight);
    const sizes = { ArrowUp: rack.h - jump, ArrowDown: rack.h + jump, Home: 0, End: Infinity, Enter: null };
    if (!Object.hasOwn(sizes, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    setHeight(sizes[e.key]);
    save();
  });
  wm.on('desktop-resize', layout);
  wm.on('layout-reset', () => { setHeight(null); save(); });
  wm.on('visibility', (win) => { if (win === rack || win === playlist) layout(); });
  for (const win of [rack, playlist]) {
    win.on('collapse', layout);
    win.on('placement', layout);
  }
  rack.on('graph', (show) => { graph = show; layout(); });
  rack.on('welcome', (show) => { welcome = show; layout(); });
  store.on('channels', layout);
  store.on('project', layout);
  layout();
}
