import { clamp, rgba } from '../util.js';
import { MAX_STEP } from '../timeline.js';
import { markers } from '../playlistops.js';
import { T } from '../theme.js';
import { snapRound, timeGrid } from './snap.js';

const BASE = 26, FLAGS = 17;
const flagFont = '600 10px "Noto Sans", sans-serif';

/** A drag lives entirely in the view until pointer-up. It must not change the
 * loop being played, project history or a saved project while in progress. */
export function createPlaylistRuler(app, time, { root, canvas, scroller, pxStep, snap, invalidate }) {
  const { store, transport } = app;
  let drag = null;
  const ctx = canvas.getContext('2d');
  const height = () => BASE + (store.project.markers.length ? FLAGS : 0);
  const range = () => drag?.range ?? transport.punchPass ?? store.project.loop;
  const flags = () => {
    const all = markers(store);
    if (drag?.moving) {
      const i = all.indexOf(drag.marker);
      if (i >= 0) all[i] = { ...drag.marker, step: drag.target };
      all.sort((a, b) => a.step - b.step);
    }
    return all;
  };
  const xAt = (step) => Math.round(step * pxStep() - scroller.scrollLeft);
  const snapped = (step, unit) => clamp(snapRound(step, unit), 0, MAX_STEP);
  const unit = (e) => e.altKey ? 0 : e.ctrlKey || e.metaKey ? snap() : store.beatSteps;
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    return { x, y: e.clientY - r.top, step: clamp((x + scroller.scrollLeft) / pxStep(), 0, MAX_STEP) };
  };

  function draw(width) {
    const h = height(), top = h - BASE;
    const loop = range();
    time.refresh(loop);
    ctx.fillStyle = T.rulerA;
    ctx.fillRect(0, 0, width, h);
    ctx.font = '10px "Noto Sans", sans-serif';
    ctx.textBaseline = 'middle';
    const { lines } = timeGrid(scroller.scrollLeft, width, pxStep(), store.beatSteps, store.barSteps, snap());
    for (const { step, x, level, label } of lines) {
      if (level === 'step') continue;
      const bar = level === 'bar';
      ctx.strokeStyle = bar ? label ? T.rulerMajor : T.rulerMinor : T.rulerTick;
      ctx.beginPath();
      ctx.moveTo(x, top + (bar ? label ? 4 : 14 : 17));
      ctx.lineTo(x, h);
      ctx.stroke();
      if (bar && label) {
        ctx.fillStyle = T.rulerText;
        ctx.fillText(String(Math.round(step / store.barSteps) + 1), x + 4, top + 10);
      }
    }
    if (loop) {
      const x = xAt(loop.start), right = xAt(loop.end);
      const active = transport.loopEnabled || !!drag?.range;
      ctx.fillStyle = transport.punch ? rgba(T.red, 0.45) : active ? T.loopBar : T.loopBarOff;
      ctx.fillRect(x, h - 8, Math.max(1, right - x), 8);
      ctx.fillStyle = transport.punch ? T.red : active ? T.accent : T.rulerMajor;
      for (const [edge, dir] of [[x, 1], [right, -1]]) {
        ctx.fillRect(edge, h - 12, dir * 2, 12);
        ctx.fillRect(edge, h - 12, dir * 5, 2);
      }
    }
    if (top) {
      ctx.fillStyle = T.gridEdge;
      ctx.fillRect(0, top - 1, width, 1);
      ctx.font = flagFont;
      const list = flags();
      for (let i = 0; i < list.length; i++) {
        const m = list[i], x = xAt(m.step), next = list[i + 1];
        const w = Math.min(ctx.measureText(m.name).width + 14, next ? xAt(next.step) - x - 1 : Infinity);
        if (x + w < 0 || x > width || w < 1) continue;
        ctx.fillStyle = rgba(T.accent, 0.14);
        ctx.fillRect(x, 0, w, top - 1);
        ctx.fillStyle = T.accent;
        ctx.fillRect(x, 0, 2, top - 1);
        if (w <= 9) continue;
        ctx.save();
        ctx.beginPath(); ctx.rect(x + 4, 0, w - 6, top - 1); ctx.clip();
        ctx.fillStyle = T.textBright || T.text;
        ctx.fillText(m.name, x + 6, 8);
        ctx.restore();
      }
    }
    ctx.fillStyle = T.gridEdge;
    ctx.fillRect(0, h - 1, width, 1);
  }

  function at({ x, y }) {
    if (y < height() - BASE) {
      ctx.font = flagFont;
      for (const m of markers(store).reverse()) {
        const left = xAt(m.step);
        if (x >= left - 2) return x <= left + ctx.measureText(m.name).width + 14 ? { marker: m } : {};
      }
    }
    const r = range();
    if (r && y >= height() - 13) {
      const a = xAt(r.start), b = xAt(r.end);
      const da = Math.abs(x - a), db = Math.abs(x - b);
      if (Math.min(da, db) <= 5) return { side: da < db ? 'start' : 'end' };
      if (x > a && x < b) return { side: 'move' };
    }
    return {};
  }

  function update(e) {
    const p = pos(e);
    if (!drag) {
      const { marker, side } = at(p);
      canvas.style.cursor = side === 'move' ? 'move' : side ? 'ew-resize' : marker ? 'grab' : 'pointer';
      return;
    }
    if (drag.id !== e.pointerId) return;
    const d = drag, dx = e.clientX - d.x;
    if (d.type === 'seek') {
      const target = snapped(p.step, e.altKey ? 0 : Math.min(snap() || 1, 4));
      if (target !== d.target) transport.seek(target);
      d.target = target;
      return;
    }
    if (Math.abs(dx) >= 4) d.moved = true;
    if (d.type === 'marker') {
      if (!d.moved) return;
      d.moving = true;
      d.target = snapped(d.marker.step + p.step - d.step, e.altKey ? 0 : snap());
    } else {
      if (!d.moved && (d.type === 'menu' || d.side)) return;
      const q = unit(e);
      const original = store.project.loop;
      if (d.side === 'move') {
        const length = original.end - original.start;
        const start = clamp(original.start + snapRound(p.step - d.step, q), 0, MAX_STEP - length);
        d.range = { start, end: start + length };
      } else {
        const a = d.side ? original[d.side === 'start' ? 'end' : 'start'] : snapped(d.step, q);
        const b = snapped(p.step, q);
        const start = Math.min(a, b);
        const end = Math.min(MAX_STEP, Math.max(a, b) + (a === b && !d.side ? q || store.beatSteps : 0));
        if (end - start > 0.001) d.range = { start, end };
      }
    }
    invalidate();
  }

  function cancel() {
    if (!drag) return false;
    const { id } = drag;
    drag = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    invalidate();
    return true;
  }

  canvas.dataset.hint = 'Seek · Shift-drag to loop · Ctrl-drag to use the grid · Drag the lower strip to move or resize · Right-click for range edits';
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    if (drag || ![0, 2].includes(e.button)) return;
    e.preventDefault();
    root.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    const { marker, side } = e.shiftKey || e.ctrlKey || e.metaKey || e.button === 2 ? {} : at(p);
    const type = e.button === 2 ? 'menu' : marker ? 'marker' : side || e.shiftKey || e.ctrlKey || e.metaKey ? 'range' : 'seek';
    drag = { type, marker, side, x: e.clientX, id: e.pointerId, step: p.step };
    update(e);
  });
  canvas.addEventListener('pointermove', update);
  canvas.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    update(e);
    const d = drag;
    cancel();
    if (d.marker) {
      if (d.moving) time.moveMarker(d.marker, d.target);
      else transport.seek(d.marker.step);
    } else if (d.range) time.setRange(d.range);
    else if (d.type === 'menu') time.menu(e, snapped(d.step, e.altKey ? 0 : snap()), at(pos(e)).marker);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(name, (e) => { if (e.pointerId === drag?.id) cancel(); });
  }
  canvas.addEventListener('dblclick', (e) => {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
    const { marker } = at(pos(e));
    if (marker) time.nameMarker(marker);
    else if (store.project.loop) time.setRange(null);
  });
  store.on('project', cancel);
  store.on('playlist', cancel);
  store.on('loop', cancel);
  return { draw, height, range, flags, cancel };
}
