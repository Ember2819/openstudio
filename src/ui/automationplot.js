import { clamp } from '../util.js';
import { T, alpha, mix } from '../theme.js';
import { beatSteps } from '../state.js';
import { pointIndex, segmentAt } from '../automationcurve.js';
import { normToValue, formatTarget, targetValid } from '../automation.js';
import { timeGrid, snapSize } from './snap.js';
import { noteColors, readableInk } from './clipcolors.js';
import { curvePath } from './curvepath.js';

export const SHAPES = {
  linear: 'Linear', smooth: 'Smooth', sine: 'Half sine', hold: 'Hold',
  stairs: 'Stairs', smoothStairs: 'Smooth stairs', pulse: 'Pulse', wave: 'Wave',
};

export function displayLevel(store, target, y) {
  return targetValid(store, target) ? formatTarget(store, target, normToValue(store, target, y)) : (100 * y).toFixed(1) + '%';
}

/** Keep coordinate conversion in a snapshot. A drag keeps using the scale
 * the user started with even if it is sliding the end of the curve. */
export function curveGrid(app, ctx, auto, view, w, h) {
  const { store } = app;
  const start = view?.start ?? 0, end = view?.end ?? auto.len;
  const labels = Array.from({ length: 5 }, (_, i) => displayLevel(store, auto.target, i / 4));
  ctx.font = '11px "Noto Sans", sans-serif';
  const width = Math.ceil(Math.max(...labels.map((s) => ctx.measureText(s).width)));
  const left = clamp(width + 18, 54, 104), right = Math.max(left + 1, w - 17);
  const top = 32, bottom = Math.max(top + 1, h - 14);
  const scale = (right - left) / (end - start);
  const bar = store.barSteps, beat = beatSteps(store.project);
  const snap = snapSize(app.ui.snap, scale, beat, bar);
  return {
    w, h, left, right, top, bottom, scale, start, end, bar, beat, snap, labels,
    x: (s) => left + (s - start) * scale, y: (level) => bottom - level * (bottom - top),
    step: (x) => start + (x - left) / scale, level: (y) => clamp((bottom - y) / (bottom - top), 0, 1),
  };
}

// Dense MIDI recordings can have thousands of points at the same pixel.
// Keep keyboard access to all points, but only one mouse target per column.
function visible(points, g) {
  const first = pointIndex(points, g.start, true) + 1;
  const last = pointIndex(points, g.end);
  const dense = last - first > g.w * 2;
  const indices = [];
  for (let i = first; i <= last;) {
    indices.push(i);
    i = dense ? Math.max(i + 1, pointIndex(points, points[i].x + 1 / g.scale)) : i + 1;
  }
  return indices;
}

export function curveAnchors(points, g, state) {
  const result = [];
  const indices = visible(points, g);
  if (indices[0] > 0 || !indices.length && points[0].x < g.start) indices.unshift(pointIndex(points, g.start, true));
  const cur = points[state.cursor];
  if (cur && cur.x >= g.start && cur.x <= g.end && !indices.includes(state.cursor)) indices.push(state.cursor);
  for (const i of indices) {
    const a = points[i], b = points[i + 1];
    if (state.mode === 'points' && b && a.curve !== 'hold' && (b.x - a.x) * g.scale >= 29) {
      const x = g.x((a.x + b.x) * 0.5);
      if (x >= g.left && x <= g.right) result.push({ kind: 'handle', index: i, x, y: g.y(segmentAt(a, b, 0.5)) });
    }
    if (a.x >= g.start) result.push({ kind: 'point', index: i, x: g.x(a.x), y: g.y(a.y) });
  }
  return result;
}

export function anchorAt(anchors, x, y, size) {
  let hit = null, distance = size;
  for (const anchor of anchors) {
    const d = Math.hypot(x - anchor.x, y - anchor.y);
    if (d <= distance) { hit = anchor; distance = d; }
  }
  return hit;
}

function drawGrid(ctx, g, labelInk) {
  const { w, h, left, right, top, bottom, start, end, scale, bar, beat, snap } = g;
  ctx.fillStyle = T.gridBg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = T.rulerB;
  ctx.fillRect(0, 0, w, 20);
  ctx.fillStyle = T.gridA;
  ctx.fillRect(left, 20, right - left, h);
  ctx.font = '11px "Noto Sans", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const { lines, barLine } = timeGrid(start * scale, right - left, scale, beat, bar, snap);
  const first = Math.floor(start / barLine);
  for (let j = first + (first % 2 ? 0 : 1); j * barLine < end; j += 2) {
    const x = Math.max(g.x(j * barLine), left);
    ctx.fillStyle = T.gridB;
    ctx.fillRect(x, 20, Math.min(g.x((j + 1) * barLine), right) - x, h);
  }
  for (const l of lines) {
    if (l.step < start || l.step > end) continue;
    const x = Math.round(g.x(l.step));
    ctx.fillStyle = l.level === 'bar' ? T.gridLineBar : l.level === 'beat' ? T.gridLineBeat :
      l.level === 'step' ? T.gridLineStep : T.gridLineSub;
    ctx.fillRect(x, 20, 1, h - 20);
    ctx.fillStyle = l.label ? T.rulerMajor : T.rulerMinor;
    ctx.fillRect(x, l.label ? 5 : 15, 1, l.label ? 15 : 5);
    if (l.label) {
      const text = String(Math.round(l.step / bar) + 1);
      ctx.fillStyle = T.rulerText;
      if (x + 5 + ctx.measureText(text).width < w) ctx.fillText(text, x + 5, 10);
    }
  }
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    if (bottom - top < 84 && i % 2) continue;
    const y = Math.round(g.y(i / 4));
    ctx.fillStyle = i === 0 || i === 4 ? T.gridLineBar : T.gridLineEdge;
    ctx.fillRect(left, y, right - left, 1);
    ctx.fillStyle = labelInk;
    ctx.fillText(g.labels[i], left - 10, y, left - 13);
  }
  ctx.fillStyle = T.gridEdge;
  ctx.fillRect(0, 19, w, 1);
}

function dot(ctx, a, state, ink, outline) {
  const { x, y, index, kind } = a;
  const active = state.cursor === index;
  const selected = state.selection.has(index);
  const hot = state.hover?.index === index && state.hover.kind === kind;
  if (kind === 'handle') {
    const r = hot ? 6 : 4;
    ctx.beginPath();
    ctx.moveTo(x - r, y); ctx.lineTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.closePath();
    ctx.lineWidth = 1.5;
    ctx.fillStyle = hot ? outline : T.gridA;
    ctx.strokeStyle = hot ? T.gridEdge : ink;
    ctx.fill(); ctx.stroke();
    return;
  }
  if (active || selected) {
    ctx.fillStyle = T.gridA;
    ctx.strokeStyle = outline;
    ctx.lineWidth = active ? 2 : 1;
    ctx.beginPath(); ctx.arc(x, y, active ? 7.5 : 6.5, 0, 2 * Math.PI);
    ctx.fill(); ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(x, y, hot ? 5.8 : 4.4, 0, 2 * Math.PI);
  ctx.lineWidth = 1.5;
  ctx.fillStyle = selected || hot ? outline : ink;
  ctx.strokeStyle = T.gridA;
  ctx.fill(); ctx.stroke();
}

export function drawCurve(ctx, g, auto, state) {
  const { left, right, top, bottom, start, end } = g;
  const ink = noteColors(T.gridA, auto.color || T.automation, 1).body;
  const outline = readableInk(T.gridA, T.textBright);
  const text = readableInk(T.gridBg, T.rulerText);
  drawGrid(ctx, g, text);
  ctx.beginPath();
  curvePath(ctx, auto.points, start, end, left, right, top, bottom);
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ink;
  ctx.stroke();
  ctx.lineTo(right, bottom); ctx.lineTo(left, bottom);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, alpha(ink, 0.22));
  fill.addColorStop(1, alpha(ink, 0.055));
  ctx.fillStyle = fill;
  ctx.fill();
  const point = auto.points[state.cursor];
  if (point && point.x >= start && point.x <= end) {
    const x = Math.round(g.x(point.x)), y = Math.round(g.y(point.y));
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = mix(T.gridA, ink, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(left, y + 0.5); ctx.lineTo(x + 0.5, y + 0.5); ctx.lineTo(x + 0.5, 20); ctx.stroke();
    ctx.setLineDash([]);
  }
  const handles = curveAnchors(auto.points, g, state);
  let active;
  for (const a of handles) {
    if (a.kind === 'point' && a.index === state.cursor) active = a;
    else dot(ctx, a, state, ink, outline);
  }
  if (active) dot(ctx, active, state, ink, outline);
  if (state.band) {
    const { x, y, w, h } = state.band;
    ctx.fillStyle = alpha(T.accent, 0.12);
    ctx.strokeStyle = T.accent;
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
  return handles;
}
