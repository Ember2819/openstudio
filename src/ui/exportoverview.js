import { h, clamp, rgba } from '../util.js';
import { T } from '../theme.js';
import { clipMuted, playlistSolo } from '../timeline.js';
import { overviewStep } from '../musicaltime.js';
import { noteColors } from './clipcolors.js';

/** A compact ruler drawn from the clips or notes that will be rendered.
 * Repaint the backing image only if the source or window size changes. */
export function exportOverview(store, onRange) {
  const canvas = h('canvas', { class: 'ex-overview', role: 'img',
    'aria-label': 'Export range. Drag across the overview or enter a start and end below.',
    'data-hint': 'Drag to select a range · Shift for single steps · Double-click for full length' });
  const image = document.createElement('canvas');
  const p = store.project;
  let pattern, span, range, drag, w, height, dpr;

  function background() {
    w = canvas.clientWidth;
    height = canvas.clientHeight;
    dpr = window.devicePixelRatio || 1;
    image.width = canvas.width = Math.round(w * dpr);
    image.height = canvas.height = Math.round(height * dpr);
    const ctx = image.getContext('2d');
    ctx.scale(dpr, dpr);
    const px = w / span;
    const top = 17, bar = store.barSteps;
    const step = bar * 2 ** Math.max(0, Math.ceil(Math.log2(36 / (px * bar))));
    ctx.fillStyle = T.gridA;
    ctx.fillRect(0, 0, w, height);
    ctx.fillStyle = T.rulerA;
    ctx.fillRect(0, 0, w, top - 2);
    ctx.font = '10px ' + getComputedStyle(canvas).fontFamily;
    for (let i = 0; i < span; i += step) {
      const x = Math.round(px * i);
      ctx.fillStyle = T.rulerText;
      ctx.fillText(String(Math.round(i / bar) + 1), x + 5, 11);
      ctx.fillStyle = T.gridLineBar;
      ctx.fillRect(x, 0, 1, height);
    }
    const rows = pattern ? p.channels.filter((ch) => pattern.notes[ch.id]?.length).map((ch) => ch.id)
      : [...new Set(p.playlist.clips.map((c) => c.track))].sort((a, b) => a - b);
    const y = new Map(rows.map((id, i) => [id, top + (height - top - 2) * i / rows.length]));
    const rowH = (height - top - 2) / Math.max(1, rows.length);
    const colors = new Map();
    function block(row, start, len, color, muted) {
      const base = muted ? T.clipMuted : color || T.accent;
      if (!colors.has(base)) colors.set(base, noteColors(T.gridA, base, 0.75, muted).body);
      ctx.fillStyle = colors.get(base);
      ctx.fillRect(Math.round(start * px), y.get(row), Math.max(1, len * px - 1), Math.max(1, rowH - 1));
    }
    if (pattern) {
      const solo = p.channels.some((ch) => ch.solo);
      for (const ch of p.channels) {
        for (const n of pattern.notes[ch.id] ?? []) block(ch.id, n.s, n.l, ch.color, ch.mute || n.m || (solo && !ch.solo));
      }
    } else {
      const solo = playlistSolo(p);
      const colors = new Map([...p.patterns, ...p.automations].map((item) => [item.id, item.color]));
      for (const c of p.playlist.clips) {
        const color = c.type === 'audio' ? '#4f8a9c' : colors.get(c.pat ?? c.autoId);
        block(c.track, c.start, c.len, color, clipMuted(p, c, solo));
      }
    }
  }

  function paint() {
    if (!span || !canvas.clientWidth) return;
    if (w !== canvas.clientWidth || height !== canvas.clientHeight || dpr !== window.devicePixelRatio) background();
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(image, 0, 0);
    ctx.scale(dpr, dpr);
    const x0 = clamp(Math.round(range.start * w / span), 0, w - 1);
    const x1 = clamp(Math.round(range.end * w / span), x0 + 1, w);
    ctx.fillStyle = rgba(T.gridA, 0.72);
    ctx.fillRect(0, 0, x0, height);
    ctx.fillRect(x1, 0, w - x1, height);
    ctx.fillStyle = T.accent;
    ctx.fillRect(x0, 0, x1 - x0, 2);
    ctx.fillRect(x0, 0, 2, height);
    ctx.fillRect(x1 - 2, 0, 2, height);
    ctx.fillRect(x0, 0, 5, 10);
    ctx.fillRect(x1 - 5, 0, 5, 10);
  }
  const observer = new ResizeObserver(paint);
  observer.observe(canvas);

  const at = (e) => overviewStep((e.clientX - canvas.getBoundingClientRect().left) / w, span, w, store.beatSteps, store.barSteps, e.shiftKey);
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !span) return;
    const x = (e.clientX - canvas.getBoundingClientRect().left) * span / w;
    const a = Math.abs(x - range.start), b = Math.abs(x - range.end);
    const fixed = Math.min(a, b) < 9 * span / w ? (a < b ? range.end : range.start) : at(e);
    drag = { id: e.pointerId, fixed, original: range };
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  function update(e) {
    if (drag?.id !== e.pointerId) return;
    const t = at(e);
    if (t !== drag.fixed) onRange({ start: Math.min(t, drag.fixed), end: Math.max(t, drag.fixed) });
  }
  canvas.addEventListener('pointermove', update);
  canvas.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    update(e);
    drag = null;
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (drag?.id !== e.pointerId) return;
    onRange(drag.original);
    drag = null;
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  canvas.addEventListener('dblclick', () => onRange({ start: 0, end: span }));
  return {
    canvas,
    show(pat, length, selection) {
      if (length !== span || pat !== pattern) w = 0;
      pattern = pat;
      span = length;
      range = selection;
      paint();
    },
    dispose() { observer.disconnect(); },
  };
}
