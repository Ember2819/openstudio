import { h, clamp, noteName } from '../util.js';
import { noteBounds } from '../notetools.js';
import { T } from '../theme.js';
import { readableInk } from './clipcolors.js';
import { timeGrid } from './snap.js';
import { sizeCanvas } from './draw.js';
import { formDialog } from './dialog.js';

const WIDTH = 392, HEIGHT = 118;

function draw(canvas, before, after, beat, bar) {
  const ctx = canvas.getContext('2d');
  sizeCanvas(canvas, ctx, WIDTH, HEIGHT);
  const a = noteBounds(before), b = noteBounds(after);
  const start = Math.min(a.start, b.start);
  const length = Math.max(a.end, b.end) - start;
  const hi = Math.max(a.high, b.high), lo = Math.min(a.low, b.low);
  const row = Math.min(14, 78 / (hi - lo + 1));
  const top = 44 - row * (hi - lo + 1) / 2;
  const scale = (WIDTH - 42) / Math.max(length, 0.125);
  const x = (s) => 35 + (s - start) * scale;
  const y = (p) => top + (hi - p) * row;
  const accent = readableInk(T.gridA, T.accent, 3);
  ctx.fillStyle = T.gridA;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = T.gridB;
  ctx.fillRect(0, 89, WIDTH, HEIGHT - 89);
  ctx.font = '10px "Noto Sans", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = T.text2;
  ctx.fillText(noteName(hi), 6, y(hi) + row / 2);
  if (lo !== hi) ctx.fillText(noteName(lo), 6, y(lo) + row / 2);
  ctx.fillText('Vel', 6, 104);
  for (const line of timeGrid(start * scale, WIDTH - 42, scale, beat, bar, 0).lines) {
    ctx.fillStyle = line.level === 'bar' ? T.gridLineBar : line.level === 'beat' ? T.gridLineBeat : T.gridLineStep;
    ctx.fillRect(Math.round(x(line.step)), 0, 1, HEIGHT);
  }
  const height = clamp(row - 2, 2, 9);
  for (const original of [true, false]) {
    ctx.strokeStyle = T.text2;
    ctx.fillStyle = original ? T.textDim : accent;
    for (const n of original ? before : after) {
      const left = Math.round(x(n.s));
      const pos = Math.round(y(n.p) + (row - height) / 2);
      const width = Math.max(2, Math.round(x(n.s + n.l)) - left - 1);
      ctx.globalAlpha = n.m ? 0.4 : original ? 0.65 : 1;
      if (original) ctx.strokeRect(left + 0.5, pos - 0.5, width - 1, height + 1);
      else ctx.fillRect(left, pos, width, height);
      ctx.fillRect(left, 114, 2, -Math.max(1, Math.round(21 * n.v)));
    }
  }
  ctx.globalAlpha = 1;
}

/** Display the same notes that Apply will commit. Cache by field values so
 * an input followed by a change event never computes a second random take. */
export async function notePreview({ title, fields, description, before, beat, bar, process }) {
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const message = h('span', { role: 'status' });
  const key = h('span', { class: 'pr-preview-key' }, h('i'), 'Original', h('i'), 'Result');
  const element = h('div', { class: 'pr-preview' }, canvas, h('div', {}, key, message));
  // Very long files can expand to many thousands of notes. Keep dialog
  // changes responsive by deferring those edits until Apply.
  const bounds = noteBounds(before);
  const span = bounds.end - bounds.start;
  // Dense overlapping notes can have a small span yet inflate a chord or
  // chop preview enormously. Bound intermediate output as well as input.
  const duration = before.reduce((sum, n) => sum + n.l, 0);
  let signature, after, deferred;
  function update(values) {
    const next = JSON.stringify(values);
    if (next === signature) return !!after || deferred;
    signature = next;
    const interval = values.size || values.rate;
    deferred = before.length > 8192 || span > 32768 || (interval > 0 && duration / interval > 32768);
    after = null;
    canvas.hidden = key.hidden = deferred;
    if (deferred) {
      message.textContent = `${before.length.toLocaleString()} notes · Preview a smaller selection`;
      return true;
    }
    try {
      after = process(before, values);
      draw(canvas, before, after, beat, bar);
      const changed = after.length !== before.length;
      message.textContent = `${changed ? before.length + ' → ' : ''}${after.length} note${after.length === 1 ? '' : 's'}`;
      return true;
    } catch (err) {
      after = null;
      message.textContent = err.message;
      canvas.hidden = key.hidden = true;
      return false;
    }
  }
  const values = await formDialog(title, fields, 'Apply', description, { element, update });
  if (!values || !update(values)) return null;
  return { values, after: after ?? process(before, values) };
}
