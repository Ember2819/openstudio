import { clamp, fmtDb } from '../util.js';
import { clipEnvelope } from '../audio/clipgain.js';
import { audibleEnd, fadeSeconds, secondsBetween } from '../audio/cliptime.js';
import { FADE_KEYS } from '../audio/clipfades.js';
import { drawWaveform } from './peaks.js';

export const SHAPES = [['linear', 'Single curve'], ['smooth', 'Smooth'], ['equalPower', 'Equal power']];
export const fadeName = (key) => key === 'fadeIn' ? 'Fade in' : 'Fade out';

/** Screen coordinates are relative to the upper left of the waveform,
 * excluding the title. Use the same geometry for painting and picking. */
export function envelopeView(clip, buffer, sd, tempo, x, width, height, viewport) {
  const px = width / clip.len;
  const end = audibleEnd(clip, buffer?.duration, sd, tempo);
  const length = secondsBetween(tempo, sd, clip.start, end);
  const fades = fadeSeconds(clip, end, sd, tempo);
  const w = (end - clip.start) * px;
  const first = Math.max(0, -x), last = Math.min(w, viewport - x);
  const at = (u) => secondsBetween(tempo, sd, clip.start, clip.start + u / px);
  const level = (u) => clipEnvelope(at(u), length, fades);
  const top = (u) => 1 + (height - 2) * (1 - level(u));
  const handles = [];
  if (w >= 28 && height >= 13) {
    const triangles = [];
    for (const key of FADE_KEYS) {
      const inward = key === 'fadeIn';
      const span = Math.min(w, (clip[key] || 0) * px);
      const pos = inward ? span : w - span;
      const mid = inward ? span / 2 : w - span / 2;
      const handle = { kind: 'length', key, x: clamp(pos, 6, w - 7), y: 4 };
      triangles.push(handle);
      if (span >= 27 && height >= 23) handles.push({ kind: 'tension', key, x: mid, y: clamp(top(mid), 5, height - 5) });
    }
    // Touching triangles should stay independently draggable.
    const [a, b] = triangles;
    if (Math.abs(a.x - b.x) < 12) {
      a.x = clamp((a.x + b.x) / 2 - 6, 6, w - 19);
      b.x = a.x + 12;
    }
    handles.push(...triangles);
    if (last - first >= 40) handles.push({ kind: 'gain', x: (first + last) / 2, y: height - 4 });
  }
  return { clip, buffer, sd, tempo, x, width, w, height, viewport, px, first, last, level, top, handles, fades };
}

export function envelopeHit(view, x, y) {
  if (y < 0 || y > view.height || x < view.first || x > view.last) return null;
  let found = null, dist = Infinity;
  for (const h of view.handles) {
    const d = Math.hypot((x - h.x) / (h.kind === 'gain' ? 10 : 7), (y - h.y) / 7);
    if (d <= 1 && d < dist) { found = h; dist = d; }
  }
  return found;
}

export function handleLabel(c, handle, fades) {
  const { kind, key } = handle;
  if (kind === 'gain') return `Gain  ${fmtDb(c.gain ?? 1)} dB`;
  if (kind === 'tension') return `${fadeName(key)} bend  ${Math.round((c[key + 'Tension'] ?? 0) * 100)}%`;
  return `${fadeName(key)}  ${+((c[key] ?? 0).toFixed(3))} steps · ${+(fades[key] * 1000).toFixed(1)} ms`;
}

function trace(ctx, view, colors, ghost = false) {
  const { clip, w, first, last, height, top, px } = view;
  if (!clip.fadeIn && !clip.fadeOut || last <= first) return;
  const a = Math.min(w, (clip.fadeIn || 0) * px);
  const b = Math.max(0, w - (clip.fadeOut || 0) * px);
  for (const [from, to] of a >= b ? [[0, w]] : [[0, a], [b, w]]) {
    const left = Math.max(from, first), right = Math.min(to, last);
    if (left >= right) continue;
    ctx.beginPath();
    ctx.moveTo(left, top(left));
    for (let i = left + 1; i < right; i++) ctx.lineTo(i, top(i));
    ctx.lineTo(right, top(right));
    ctx.lineWidth = height >= 20 ? 1.5 : 1;
    ctx.strokeStyle = colors.selected;
    ctx.stroke();
    if (ghost) continue;
    ctx.lineTo(right, 0);
    ctx.lineTo(left, 0);
    ctx.closePath();
    ctx.fillStyle = colors.body;
    ctx.globalAlpha = 0.5;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

// The topmost recording covers the other take on a shared playlist lane.
// Show the actual shared time and the curve of the hidden recording.
function drawOverlap(ctx, y, colors, { view, from, to, edge }) {
  const { x, height } = view;
  ctx.save();
  ctx.beginPath();
  ctx.rect(from, y, to - from, height);
  ctx.clip();
  ctx.fillStyle = colors.selected;
  ctx.globalAlpha = 0.09;
  ctx.fillRect(from, y, to - from, height);
  ctx.globalAlpha = 0.95;
  ctx.setLineDash([3, 2]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = colors.selected;
  ctx.beginPath();
  ctx.moveTo(edge, y);
  ctx.lineTo(edge, y + height);
  ctx.stroke();
  ctx.translate(x, y);
  trace(ctx, view, colors, true);
  ctx.restore();
}

function drawHandle(ctx, h, colors, active) {
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = colors.body;
  ctx.fillStyle = active ? colors.selected : colors.label;
  ctx.beginPath();
  if (h.kind === 'length') {
    ctx.moveTo(h.x - 5, 1);
    ctx.lineTo(h.x + 5, 1);
    ctx.lineTo(h.x, 9);
    ctx.closePath();
  } else if (h.kind === 'gain') {
    ctx.arc(h.x, h.y + 3, 6.5, Math.PI, 2 * Math.PI);
    ctx.closePath();
  } else ctx.arc(h.x, h.y, active ? 4.5 : 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** Draw only the visible pixels, including when zoomed into a very long take. */
export function drawEnvelope(ctx, view, y, colors, { controls = false, preview = true, active, overlaps } = {}) {
  const { clip, buffer, x, width, height, viewport, level, sd, tempo, handles } = view;
  const gain = clip.gain ?? 1;
  const scale = preview && (clip.fadeIn || clip.fadeOut || gain !== 1) ? (u) => gain * level(u) : null;
  ctx.save();
  ctx.fillStyle = colors.note;
  if (buffer) drawWaveform(ctx, buffer, clip, x, y, width, height, viewport, sd, tempo, scale);
  if (overlaps) for (const o of overlaps) drawOverlap(ctx, y, colors, o);
  ctx.translate(x, y);
  trace(ctx, view, colors);
  if (controls) {
    for (const h of handles) drawHandle(ctx, h, colors, active?.kind === h.kind && active.key === h.key);
  }
  ctx.restore();
}
