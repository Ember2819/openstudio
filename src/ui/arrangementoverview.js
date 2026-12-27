import { h, clamp } from '../util.js';
import { T, appearance } from '../theme.js';
import { barSteps } from '../state.js';
import { clipMuted, playlistSolo } from '../timeline.js';
import { sizeCanvas } from './draw.js';
import { MIN_SCALE, MAX_SCALE } from './playlistview.js';

/** A map of the song, excluding the empty bars that the grid adds for editing.
 * Only the viewport and transport marker change as playback scrolls. */
export function arrangementOverview(store, space, { read, move, fit, restore, invalidate }) {
  const canvas = h('canvas');
  const box = h('div', { class: 'pl-map-view' });
  const needle = h('div', { class: 'pl-map-play', hidden: true });
  const map = h('div', {
    class: 'pl-map', tabIndex: 0, role: 'slider', 'aria-valuemin': 0, 'aria-label': 'Playlist viewport',
    'data-hint': 'Song overview · Drag to pan or drag an edge to zoom · Shift-drag a range · Double-click to fit',
  }, canvas, box, needle);
  space.append(map);
  const ctx = canvas.getContext('2d');
  let dirty = true, end = 0, drag;
  const mark = () => { dirty = true; invalidate(); };
  store.on('project', () => {
    if (drag) finish(false);
    end = 0;
    mark();
  });
  for (const event of ['playlist', 'patterns', 'loop']) store.on(event, mark);
  appearance.on('change', mark);
  new ResizeObserver(mark).observe(map);

  function paint(w, height) {
    const p = store.project, clips = p.playlist.clips;
    const colors = new Map(p.patterns.map((pat) => [pat.id, pat.color]));
    const autos = new Map(p.automations.map((a) => [a.id, a.color]));
    end = Math.max(4 * barSteps(p), store.playlistEndStep(), p.loop?.end || 0);
    for (const m of p.markers) end = Math.max(end, m.step);
    const lanes = [...new Set(clips.map((c) => c.track))].sort((a, b) => a - b);
    const rows = new Map(lanes.map((lane, i) => [lane, i]));
    const row = (height - 6) / Math.max(1, lanes.length);
    const scale = w / end;
    const solo = playlistSolo(p);
    sizeCanvas(canvas, ctx, w, height);
    for (const c of clips) {
      const color = c.type === 'audio' ? '#4f8a9c' : c.type === 'automation' ? autos.get(c.autoId) : colors.get(c.pat);
      ctx.fillStyle = clipMuted(p, c, solo) ? T.clipMuted : color || T.accent;
      ctx.fillRect(Math.floor(c.start * scale), 3 + Math.floor(rows.get(c.track) * row),
        Math.max(1, Math.ceil(c.len * scale) - 1), Math.max(1, Math.round(row) - 1));
    }
    ctx.fillStyle = T.accent;
    if (p.loop) ctx.fillRect(p.loop.start * scale, 0, (p.loop.end - p.loop.start) * scale, 2);
    for (const m of p.markers) ctx.fillRect(Math.min(w - 1, m.step * scale), 0, 1, height);
    map.setAttribute('aria-valuemax', Math.ceil(end));
    dirty = false;
  }

  // WebKit quantizes scrollLeft to CSS pixels. A move of one bar can
  // otherwise be reported as the preceding bar, and drift with every press.
  function snapBar(step, bar, pixel) {
    const nearest = Math.round(step / bar) * bar;
    return Math.abs(step - nearest) <= pixel * 0.51 ? nearest : step;
  }

  function draw() {
    if (dirty) map.hidden = !store.project.playlist.clips.length;
    if (map.hidden || !map.clientWidth) return;
    if (dirty) paint(map.clientWidth, map.clientHeight);
    const { left, span, width } = read();
    const bar = barSteps(store.project);
    const start = Math.min(end, left);
    const first = Math.floor(snapBar(left, bar, span / width) / bar) + 1;
    const last = Math.max(first, Math.ceil(snapBar(left + span, bar, span / width) / bar));
    box.style.left = Math.min(100 * start / end, 100 - 300 / map.clientWidth) + '%';
    box.style.width = 100 * Math.min(span, end - start) / end + '%';
    const current = String(Math.round(start));
    if (current !== map.getAttribute('aria-valuenow')) map.setAttribute('aria-valuenow', current);
    const label = first === last ? `Bar ${first}` : `Bars ${first} to ${last}`;
    if (label !== map.getAttribute('aria-valuetext')) map.setAttribute('aria-valuetext', label);
  }
  function playhead(step) {
    if (map.hidden || !end) return;
    needle.hidden = step == null || step > end;
    if (!needle.hidden) needle.style.left = `min(${100 * step / end}%, 100% - 2px)`;
  }

  function at(e) {
    const r = map.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1) * end;
  }
  function edge(e) {
    const r = box.getBoundingClientRect();
    const l = Math.abs(e.clientX - r.left), rgt = Math.abs(e.clientX - r.right);
    // Preserve a target for panning even on a very small viewport.
    if (Math.min(l, rgt) > Math.min(r.width / 4, 5)) return '';
    return l < rgt ? 'left' : 'right';
  }
  function zoom(length, anchor, fraction, remember) {
    const { width } = read();
    const span = clamp(Math.abs(length), width / MAX_SCALE, width / MIN_SCALE);
    move(Math.max(0, anchor - fraction * span), span, remember);
  }
  function pan(left, span, remember) {
    move(clamp(left, 0, Math.max(0, end - span)), span, remember);
  }
  function slide(e) {
    const { kind, start, left, span, changed } = drag;
    const x = at(e);
    if (!changed && start === x && kind !== 'center') return;
    drag.changed = true;
    if (kind === 'range') zoom(x - start, start, x < start ? 1 : 0, !changed);
    else if (kind === 'left') zoom(Math.max(0, left + span - x), left + span, 1, !changed);
    else if (kind === 'right') zoom(Math.max(0, x - left), left, 0, !changed);
    else pan(kind === 'center' ? x - span / 2 : left + x - start, span, !changed);
  }
  function finish(cancel) {
    const prev = drag;
    drag = null;
    map.style.cursor = '';
    if (map.hasPointerCapture(prev.id)) map.releasePointerCapture(prev.id);
    if (cancel && prev.changed) restore();
  }
  map.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !end) return;
    e.preventDefault();
    if (e.detail === 2) return;
    const { left, span } = read();
    const start = at(e);
    const kind = e.shiftKey ? 'range' : edge(e) || (start < left || start > left + span ? 'center' : 'pan');
    drag = { kind, id: e.pointerId, start, left, span };
    map.style.cursor = kind === 'center' || kind === 'pan' ? 'grabbing' : 'ew-resize';
    if (e.isTrusted) map.setPointerCapture(e.pointerId);
    slide(e);
  });
  map.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) slide(e);
    else if (!drag) map.style.cursor = e.shiftKey || edge(e) ? 'ew-resize' : '';
  });
  map.addEventListener('pointerup', (e) => { if (drag?.id === e.pointerId) { slide(e); finish(false); } });
  for (const event of ['pointercancel', 'lostpointercapture']) {
    map.addEventListener(event, (e) => { if (drag?.id === e.pointerId) finish(true); });
  }
  window.addEventListener('keydown', (e) => {
    if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
  }, true);
  map.addEventListener('dblclick', fit);
  map.addEventListener('wheel', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (drag || !e.deltaY) return;
    const { left, span } = read();
    const x = at(e);
    zoom(span * (e.deltaY > 0 ? 1.3 : 1 / 1.3), x, clamp((x - left) / span, 0, 1), true);
  }, { passive: false });
  map.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || drag) return;
    const { left, span, width } = read();
    const bar = barSteps(store.project);
    const step = snapBar(left, bar, span / width);
    const jump = Math.ceil(span / width / bar) * bar;
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowDown': pan(step - jump, span, true); break;
      case 'ArrowRight': case 'ArrowUp': pan(step + jump, span, true); break;
      case 'Home': pan(0, span, true); break;
      case 'End': pan(end - span, span, true); break;
      case 'PageUp': pan(left + span, span, true); break;
      case 'PageDown': pan(left - span, span, true); break;
      case '+': case '=': case '-': zoom(span * (e.key === '-' ? 1.3 : 1 / 1.3), left + span / 2, 0.5, true); break;
      case 'Enter': fit(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  });
  return { draw, playhead };
}
