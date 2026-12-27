import { h, clamp, COLORS } from '../util.js';
import { appearance } from '../theme.js';
import { formatPosition } from '../musicaltime.js';
import { CURVES } from '../automationcurve.js';
import { automationName, describeTarget } from '../automation.js';
import { applyCurve, flatCurve, invertPoints, removePoints, setLevels, shapePoints } from '../automationedit.js';
import { showToast } from './toast.js';
import { closeMenus, showMenu } from './menu.js';
import { sizeCanvas } from './draw.js';
import { canvasList } from './accessibility.js';
import { automationControls } from './automationcontrols.js';
import { installAutomationGestures } from './automationgestures.js';
import { installAutomationKeys, sourcePlacement, visibleWindow, zoomWindow } from './automationnavigation.js';
import { anchorAt, curveGrid, displayLevel, drawCurve, SHAPES } from './automationplot.js';

/** A source curve is edited once, even when it appears in several clips. */
export function createAutomationEditor(app) {
  const { store, wm, transport } = app;
  const win = wm.create({
    id: 'automation', title: 'Automation', icon: 'fx', minW: 420, minH: 220,
    rect: (w, h) => ({ x: Math.max(0, (w - 770) / 2), y: Math.max(0, (h - 398) / 2), w: 770, h: 398 }),
    visible: false,
  });
  // A saved window layout has no source id until the user opens a curve.
  if (win.visible) win.hide();
  const state = {
    mode: 'points', slide: false, stretch: false, normalized: false, cursor: 0, selection: new Set([0]),
    draft: null, drag: null, view: null, band: null, hover: null, tip: '',
    // On screen a point chooses the segment arriving at it. In storage
    // the left endpoint carries the shape, including a trimmed window.
    get segment() { return Math.max(0, this.cursor - 1); },
  };
  const canvas = h('canvas', { class: 'ae-canvas', 'aria-hidden': 'true' });
  const playhead = h('div', { class: 'ae-playhead', hidden: true, 'aria-hidden': 'true' });
  const grid = h('div', { class: 'ae-wrap', 'aria-label': 'Automation points' }, canvas, playhead);
  const sourceTarget = h('span', { class: 'ae-target' });
  win.titleExtra.append(sourceTarget, h('span', { class: 'tb-flex' }));
  const option = h('div', { class: 'ae-option', role: 'option' });
  const ctx = canvas.getContext('2d');
  let id = null, copied = null, selected = null, instances = [];
  let layout, anchors = [], width = 0, height = 0;
  const read = () => state.draft ?? store.automation(id);
  const focus = () => grid.focus({ preventScroll: true });
  const rename = () => app.actions.renameAutomation(id);
  const ops = {
    read, focus, select, commit, shape, actions, visit, copy, paste, remove, selectAll,
    openPointMenu, curveMenu, redraw, rename, zoom, pan, seek,
    grid: () => layout, hit: (x, y, size) => anchorAt(anchors, x, y, size),
    editLevel: () => fields.editLevel(),
  };
  const fields = automationControls(app, state, ops);
  const root = h('div', { class: 'ae-root' }, fields.toolbar, grid, fields.inspector, fields.footer);
  canvasList(root, grid, option, 'Left and right visit points. Shift and arrows move in time. Up and down change level. Ctrl and arrows extend selection. Insert splits a segment. Enter types a value. Shift F10 opens more actions.');
  win.body.append(root);
  ops.cancel = installAutomationGestures(canvas, state, ops);
  installAutomationKeys(grid, state, ops);

  function select(index, indices = null) {
    const n = read()?.points.length ?? 1;
    state.cursor = clamp(index, 0, n - 1);
    state.selection = indices ?? new Set([state.cursor]);
  }
  function follow() {
    if (!state.view) return;
    const a = read(), x = a.points[state.cursor].x;
    const { start, end } = state.view;
    const span = end - start;
    if (x < start || x > end || end > a.len) state.view = visibleWindow(a.len, x - span / 2, span);
  }
  function visit(index, extend = false) {
    const next = clamp(index, 0, read().points.length - 1);
    if (extend) {
      for (let i = Math.min(next, state.cursor); i <= Math.max(next, state.cursor); i++) state.selection.add(i);
    }
    select(next, extend ? state.selection : null);
    state.hover = null;
    follow();
    redraw(true);
  }
  function selectAll() { state.selection = new Set(read().points.keys()); redraw(); }

  function commit(draft) {
    const a = store.automation(id);
    if (!a || state.drag) return;
    try { store.transaction(() => applyCurve(store, a, draft)); }
    catch (error) { showToast(error.message); redraw(true); return; }
    if (draft.index != null || state.cursor >= a.points.length || [...state.selection].some((i) => i >= a.points.length)) {
      select(draft.index ?? state.cursor);
    }
    state.hover = null;
    selected = a.points;
    follow();
    store.emit('playlist');
    redraw(true);
  }
  function shape(patch) {
    const segments = new Set();
    for (const i of state.selection) segments.add(Math.max(i - 1, 0));
    try { commit(shapePoints(read(), segments, patch)); }
    catch (error) { showToast(error.message); }
  }
  function copy() {
    copied = read().points[state.cursor].y;
    showToast('Copied level ' + displayLevel(store, read().target, copied), { timeout: 1400 });
  }
  function paste() {
    if (copied == null) { showToast('Copy a point value first.'); return; }
    commit(setLevels(read(), state.selection, copied));
  }
  function remove() {
    if (read().points.length - state.selection.size < 2) { showToast('Keep at least two points.'); return; }
    let before = 0;
    for (const i of state.selection) if (i < state.cursor) before++;
    commit({ ...removePoints(read(), state.selection), index: state.cursor - before });
  }

  function curveMenu() {
    const current = read().points[state.segment];
    return CURVES.map((curve) => ({
      label: SHAPES[curve], checked: curve === (current.curve ?? 'linear'),
      action: () => shape({ curve }),
    }));
  }
  function openPointMenu(e) {
    const a = read(), pt = a.points[state.cursor], r = grid.getBoundingClientRect();
    const items = [
      { title: 'Point ' + (state.cursor + 1) + '  ·  ' + displayLevel(store, a.target, pt.y) },
      { label: 'Type value…', shortcut: 'Enter', action: ops.editLevel },
      { label: 'Copy value', shortcut: 'Ctrl+C', action: copy },
      { label: 'Paste value', shortcut: 'Ctrl+V', disabled: copied == null, action: paste },
      { label: 'Invert selection', action: () => commit(invertPoints(read(), state.selection)) },
      { label: 'Delete selection', disabled: a.points.length - state.selection.size < 2, shortcut: 'Del', action: remove },
    ];
    if (a.points.length > 1) items.push({ separator: true }, { title: 'Segment to point ' + (state.segment + 2) }, ...curveMenu());
    showMenu(items, e?.clientX ?? r.left + layout.x(pt.x), e?.clientY ?? r.top + layout.y(pt.y), { trigger: grid, keyboard: !e });
  }
  function actions() {
    const source = read();
    return [
      { label: 'Select all points', shortcut: 'Ctrl+A', action: selectAll },
      { label: 'Invert curve', action: () => commit(invertPoints(read(), read().points.keys())) },
      { label: 'Flatten to selected level', action: () => commit({ ...flatCurve(read(), read().points[state.cursor].y), index: 0 }) },
      { label: 'Fit curve', shortcut: 'Ctrl+0', action: () => zoom(0) },
      { separator: true },
      { label: 'Place at playhead', action: () => app.actions.placeAutomation(id) },
      { label: 'Rename…', shortcut: 'F2', action: rename },
      { label: 'Color', submenu: COLORS.map((color) => ({
        label: color, swatch: color, checked: source.color === color, action: () => {
          if (store.automation(id) !== source) return;
          store.transaction(() => { source.color = color; });
          store.emit('playlist');
          redraw();
        },
      })) },
      { label: 'Delete automation…', action: () => app.actions.removeAutomation(id) },
    ];
  }

  function zoom(factor, anchor) {
    const a = read();
    if (!a || state.drag) return;
    const current = a.points[state.cursor].x;
    if (anchor == null) anchor = current >= layout.start && current <= layout.end ? current : (layout.start + layout.end) / 2;
    state.view = zoomWindow(a.len, state.view, factor, anchor);
    state.hover = null;
    redraw();
  }
  function pan(delta, grid) {
    state.view = visibleWindow(read().len, grid.start + delta, grid.end - grid.start);
    state.hover = null;
    redraw();
  }
  function seek(step) {
    const at = sourcePlacement(store.project, id, step, transport.position());
    if (at == null) { showToast('This part of the curve has no active clip in the song.'); return; }
    if (transport.mode !== 'song') transport.setMode('song');
    transport.seek(at);
  }
  function resize() {
    width = grid.clientWidth; height = grid.clientHeight;
    if (!width || !height) return;
    sizeCanvas(canvas, ctx, width, height);
    redraw();
  }
  function redraw(reset = false) {
    if (!win.visible || !width || !height) return;
    const a = read();
    if (!a) return;
    const fixed = state.drag && state.drag.kind !== 'pan';
    layout = fixed ? state.drag.g : curveGrid(app, ctx, a, state.view, width, height);
    anchors = drawCurve(ctx, layout, a, state);
    fields.refresh(a, reset);
    const pt = a.points[state.cursor];
    const [bar, step] = formatPosition(pt.x, store.barSteps).split(':');
    const label = ['bar ' + bar, 'step ' + step, displayLevel(store, a.target, pt.y)];
    if (a.points.length > 1) label.push(SHAPES[a.points[state.segment].curve || 'linear']);
    if (state.selection.size > 1) label.push(state.selection.size + ' points selected');
    option.id = 'automation-point-' + state.cursor;
    option.setAttribute('aria-posinset', String(state.cursor + 1));
    option.setAttribute('aria-setsize', String(a.points.length));
    option.setAttribute('aria-selected', 'true');
    option.setAttribute('aria-label', label.join(', '));
    grid.setAttribute('aria-activedescendant', option.id);
    update();
  }
  let previous = '';
  function update() {
    if (!win.visible || win.collapsed || !layout) return;
    const now = transport.effectiveMode === 'song' ? transport.position() : -1;
    let time = null;
    for (const c of instances) {
      if (c.start > now) break;
      time = now < c.start + c.len ? now - c.start + (c.offset || 0) : null;
    }
    const x = time == null || time < layout.start || time > layout.end ? null : Math.round(layout.x(time));
    if (x === previous) return;
    previous = x;
    playhead.hidden = x == null;
    if (x != null) playhead.style.transform = `translateX(${x}px)`;
  }

  function title(a) {
    const name = automationName(store, a), target = describeTarget(store, a.target);
    const label = name === target ? name : name + '  ·  ' + target;
    const text = 'Automation — ' + name;
    if (win.title !== text || grid.getAttribute('aria-label') !== 'Automation points for ' + label) {
      win.setTitle(text);
      sourceTarget.textContent = name === target ? '' : target;
      win.el.setAttribute('aria-label', 'Automation — ' + label);
      grid.setAttribute('aria-label', 'Automation points for ' + label);
    }
  }
  function dismissMenu() {
    if (root.querySelector('[aria-haspopup=menu][aria-expanded=true]')) closeMenus();
  }
  function sync(history = false) {
    if (id == null) return;
    const a = store.automation(id);
    if (!a) { id = null; win.hide(); return; }
    instances = store.project.playlist.clips.filter((c) => c.type === 'auto' && c.autoId === id &&
      !c.mute && !store.project.playlist.tracks[c.track]?.mute).sort((a, b) => a.start - b.start);
    title(a);
    if (history || selected !== a.points) {
      dismissMenu();
      selected = a.points;
      ops.cancel();
      select(state.cursor);
      state.hover = null;
      follow();
      redraw(true);
    }
  }
  function open(source, index = 0) {
    if (!store.automation(source)) return;
    ops.cancel();
    id = source;
    state.view = state.hover = null;
    state.mode = 'points';
    select(index);
    sync(true);
    win.show();
    resize();
    focus();
  }

  store.on('project', (e) => {
    if (e?.history) sync(true);
    else { id = null; copied = null; win.hide(); }
  });
  store.on('playlist', () => sync());
  for (const event of ['channels', 'mixer']) store.on(event, () => {
    const a = read();
    if (win.visible && a) title(a);
  });
  win.on('hide', () => { dismissMenu(); ops.cancel(); id = selected = null; instances = []; });
  win.on('show', resize);
  app.on('snap', () => redraw());
  appearance.on('change', () => redraw());
  new ResizeObserver(resize).observe(grid);
  return { open, win, update };
}
