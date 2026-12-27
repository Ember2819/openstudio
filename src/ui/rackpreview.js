import { ROOT_NOTE, clamp } from '../util.js';
import { T } from '../theme.js';
import { noteStep } from '../stepedit.js';
import { readableInk } from './clipcolors.js';
import { previewGrid } from './rackgrid.js';
import { sizeCanvas } from './draw.js';

// Muted hits and notes with sub-step swing still work as steps. Chords,
// rolls, slides and pitched or sustained notes need a piano-roll preview.
export function rackNotes(notes, root = ROOT_NOTE) {
  const hits = new Map();
  let melodic = false, low = Infinity, high = -Infinity;
  for (const n of notes) {
    const i = noteStep(n);
    const velocity = n.m ? 1 : 1 + Math.max(1, Math.round(n.v * 100));
    const previous = hits.get(i) || 0;
    if (previous || n.p !== root || n.l > 1 || n.sl) melodic = true;
    if (velocity > previous) hits.set(i, velocity);
    low = Math.min(low, n.p);
    high = Math.max(high, n.p);
  }
  return { hits, notes, low, high, melodic };
}

/** Aim at the voice under the pointer, falling back to the nearest event. */
export function previewTarget(data, step, y = 0.5) {
  const pitch = data.high - clamp(y, 0, 1) * (data.high - data.low);
  let best, nearest = Infinity, vertical = Infinity;
  for (const n of data.notes) {
    const distance = step == null ? n.s : Math.max(0, n.s - step, step - n.s - n.l);
    const height = Math.abs(n.p - pitch);
    if (distance < nearest || (distance === nearest && height < vertical)) {
      best = n;
      nearest = distance;
      vertical = height;
    }
  }
  return { step: step ?? best?.s ?? 0, pitch: best?.p };
}

export function drawRackPreview(row, viewport, bar) {
  const { first, end, group } = viewport;
  const { low, high, notes } = row.data;
  const w = row.preview.clientWidth, h = row.preview.clientHeight;
  if (!w || !h) return;
  const canvas = row.preview.firstChild;
  const ctx = canvas.getContext('2d');
  sizeCanvas(canvas, ctx, w, h);
  const { x, right } = previewGrid(viewport, w);
  ctx.fillStyle = T.gridA;
  ctx.fillRect(0, 0, w, h);
  for (let i = first; i < end; i++) {
    const start = Math.round(x(i));
    if (Math.floor(i / bar) % 2) {
      ctx.fillStyle = T.gridB;
      ctx.fillRect(start, 0, Math.round(x(i + 1)) - start, h);
    }
    if (i % group === 0 || i % bar === 0) {
      ctx.fillStyle = i % bar === 0 ? T.gridLineBar : T.gridLineBeat;
      ctx.fillRect(start, 0, 1, h);
    }
  }
  const height = clamp(Math.floor((h - 5) / (high - low + 1)), 2, 5);
  const range = h - height - 6;
  ctx.fillStyle = readableInk(T.gridA, row.ch.color, 3);
  for (const n of notes) {
    if (n.s + n.l <= first || n.s >= end) continue;
    const y = Math.round(3 + range * (high > low ? (high - n.p) / (high - low) : 0.5));
    const start = Math.round(x(n.s));
    ctx.globalAlpha = n.m ? 0.3 : 0.6 + n.v * 0.4;
    ctx.fillRect(start, y, Math.max(2, Math.round(right(n.s + n.l)) - start), height);
  }
  ctx.globalAlpha = 1;
}
