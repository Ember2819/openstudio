import { clamp } from '../util.js';
import { isPeriodic } from '../automationcurve.js';
import { insertPoint, movePoints, paintCurve, shapePoints } from '../automationedit.js';
import { snapRound } from './snap.js';
import { showToast } from './toast.js';

/** The same vertical motion works on a Playlist handle or in the editor. */
export function bendSegment(a, index, dy, fine) {
  const pt = a.points[index];
  const amount = dy * (fine ? 0.2 : 1);
  const direction = a.points[index + 1].y >= pt.y ? 1 : -1;
  const shape = isPeriodic(pt.curve)
    ? { cycles: clamp(Math.round((pt.cycles ?? 4) - amount / 8), 2, 32) }
    : { tension: clamp((pt.tension || 0) - direction * amount / 100, -1, 1) };
  return shapePoints(a, [index], shape);
}

export function installAutomationGestures(canvas, state, ops) {
  const { read, focus, redraw, select, commit } = ops;
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const hit = (p, e) => p.y < 20 ? { kind: 'ruler' } : ops.hit(p.x, p.y, e.pointerType === 'touch' ? 16 : 9);
  function clear() {
    const drag = state.drag;
    if (!drag) return;
    state.drag = state.draft = state.band = state.hover = null;
    state.tip = '';
    canvas.style.cursor = '';
    if (canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    return drag;
  }
  function cancel() {
    const drag = clear();
    if (!drag) return false;
    select(drag.cursor, drag.selection);
    redraw(true);
    return true;
  }

  function down(e) {
    const a = read(), g = ops.grid();
    if (!a || !g || state.drag || ![0, 1, 2].includes(e.button)) return;
    e.preventDefault();
    const p = local(e), target = hit(p, e);
    const index = target?.index;
    const ctrl = e.ctrlKey || e.metaKey, right = e.button === 2;
    const grid = e.altKey ? 0 : g.snap;
    const step = clamp(snapRound(g.step(p.x), grid), 0, a.len);
    focus();
    if (target?.kind === 'ruler' && e.button === 0) { if (e.detail < 2) ops.seek(step); return; }
    if (right && !e.shiftKey && target?.kind === 'point') {
      if (!state.selection.has(index)) select(index);
      else select(index, state.selection);
      redraw();
      ops.openPointMenu(e);
      return;
    }
    if (right && !e.shiftKey && target?.kind === 'handle') {
      select(index + 1);
      commit(shapePoints(a, [index], isPeriodic(a.points[index].curve) ? { cycles: 4 } : { tension: 0 }));
      return;
    }
    const drag = {
      id: e.pointerId, a, p, g, index, step, cursor: state.cursor, selection: new Set(state.selection),
      kind: 'point', right, moved: false,
    };
    if (e.button === 1) drag.kind = 'pan';
    else if (state.mode === 'steps' && !right) {
      drag.kind = 'steps';
      drag.cell = grid || Math.max(1 / 96, 3 / g.scale);
      drag.last = { x: step, y: g.level(p.y) };
    } else if (target?.kind === 'handle' && !right) {
      drag.kind = 'bend';
      select(index + 1);
    } else if (target?.kind === 'point' && !right) {
      drag.toggle = ctrl;
      if (state.selection.has(index)) select(index, state.selection);
      else select(index);
    } else if (ctrl && !right) {
      drag.kind = 'band';
      drag.add = e.shiftKey;
    } else {
      const draft = insertPoint(a, step, right && e.shiftKey ? null : g.level(p.y));
      state.draft = drag.a = { ...a, points: draft.points };
      drag.index = draft.index;
      select(draft.index);
    }
    state.drag = drag;
    state.hover = null;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* a synthesized event may have no device */ }
    if (drag.kind === 'steps') move(e);
    else redraw(true);
  }

  function change(e, drag, p) {
    const { a, g, index, kind } = drag;
    const dx = p.x - drag.p.x, dy = p.y - drag.p.y;
    const ctrl = e.ctrlKey || e.metaKey;
    if (kind === 'steps') {
      const step = clamp(snapRound(g.step(p.x), e.altKey ? 0 : g.snap), 0, a.len);
      const next = { x: step, y: g.level(p.y) };
      const painted = paintCurve(read(), drag.last, next, drag.cell, e.shiftKey);
      drag.last = next;
      state.draft = { ...a, points: painted.points };
      select(painted.index);
      return;
    }
    if (!drag.moved && Math.hypot(dx, dy) < 2) return;
    drag.moved = true;
    if (kind === 'pan') {
      ops.pan(-dx / g.scale, g);
    } else if (kind === 'band') {
      const x = Math.min(p.x, drag.p.x), y = Math.min(p.y, drag.p.y);
      state.band = { x, y, w: Math.abs(dx), h: Math.abs(dy) };
      const selected = new Set(drag.add ? drag.selection : []);
      let last;
      for (const [i, pt] of a.points.entries()) {
        if (g.x(pt.x) < x || g.x(pt.x) > x + Math.abs(dx) || g.y(pt.y) < y || g.y(pt.y) > y + Math.abs(dy)) continue;
        selected.add(i); last = i;
      }
      if (selected.size) select(last ?? drag.cursor, selected);
      else select(drag.cursor, drag.selection);
    } else if (kind === 'bend') {
      const periodic = isPeriodic(a.points[index].curve);
      state.draft = { ...a, ...bendSegment(a, index, dy, ctrl) };
      state.tip = periodic ? 'Drag to change divisions   ·   Ctrl for fine control' : 'Drag to bend   ·   Right-click to reset';
    } else {
      const pt = a.points[index];
      const to = snapRound(pt.x + dx / g.scale, e.altKey ? 0 : g.snap);
      const time = ctrl || Math.abs(dx) < 2 ? 0 : to - pt.x;
      const level = e.shiftKey ? 0 : -dy / (g.bottom - g.top);
      const end = state.selection.size === 1 && index === a.points.length - 1 && pt.x === a.len;
      state.draft = { ...a, ...movePoints(a, state.selection, time, level, state.slide || end) };
      state.tip = 'Ctrl locks time   ·   Shift locks level   ·   Alt skips snap';
    }
  }

  function move(e) {
    const p = local(e), drag = state.drag;
    if (!drag) {
      const target = hit(p, e);
      if (state.hover?.kind === target?.kind && state.hover?.index === target?.index) return;
      state.hover = target;
      canvas.style.cursor = target?.kind === 'handle' ? 'ns-resize' : target?.kind === 'ruler' ? 'pointer'
        : target && state.mode === 'points' ? 'move' : 'crosshair';
      redraw();
    } else if (e.pointerId === drag.id) {
      try { change(e, drag, p); redraw(); }
      catch (error) { cancel(); showToast(error.message); }
    }
  }

  function end(e) {
    if (e.pointerId !== state.drag?.id) return;
    move(e);
    const draft = state.draft;
    const drag = clear();
    if (!drag) return;
    if (draft) commit(draft);
    else if (!drag.moved && drag.toggle) {
      const set = drag.selection;
      if (set.has(drag.index) && set.size > 1) set.delete(drag.index);
      else set.add(drag.index);
      select(set.has(drag.index) ? drag.index : set.values().next().value, set);
    } else if (!drag.moved && drag.kind === 'point') select(drag.index);
    redraw(true);
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  for (const type of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(type, (e) => {
    if (e.pointerId === state.drag?.id) cancel();
  });
  canvas.addEventListener('pointerleave', () => {
    if (!state.drag && state.hover) { state.hover = null; redraw(); }
  });
  canvas.addEventListener('dblclick', (e) => {
    if (local(e).y < 20) ops.zoom(0);
    else if (state.mode === 'points') ops.editLevel();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.drag || !ops.grid()) return;
    if (e.ctrlKey || e.metaKey) ops.zoom(e.deltaY < 0 ? 1.4 : 1 / 1.4, ops.grid().step(local(e).x));
    else if (state.view) ops.pan((e.deltaX || e.deltaY) / ops.grid().scale, ops.grid());
  }, { passive: false });
  window.addEventListener('blur', cancel);
  return cancel;
}
