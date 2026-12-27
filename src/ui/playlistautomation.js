// Direct automation edits live in source time, including when the
// placement begins inside a segment. A preview is shared by all repeats.
import { clamp, rgba } from '../util.js';
import { curvePath } from './curvepath.js';
import { formatPosition } from '../musicaltime.js';
import { CURVES, isPeriodic } from '../automationcurve.js';
import { insertPoint, movePoints, paintCurve, removePoints, shapePoints } from '../automationedit.js';
import { SHAPES, anchorAt, curveAnchors, displayLevel } from './automationplot.js';
import { bendSegment } from './automationgestures.js';
import { showMenu } from './menu.js';
import { hint } from './knob.js';
import { showToast } from './toast.js';
import { snapRound } from './snap.js';

function view(c, x, y, height, scale, width) {
  const offset = c.offset || 0, stop = x + c.len * scale;
  const left = Math.max(0, x), right = Math.min(stop, width);
  const top = y + 4, bottom = y + height - 4;
  return {
    w: right - left, start: offset + (left - x) / scale, end: offset + (right - x) / scale,
    left, right, top, bottom, scale, offset, stop,
    x: (step) => clamp(x + (step - offset) * scale, x + 5, stop - 6),
    y: (v) => bottom - v * (bottom - top),
    level: (py) => clamp((bottom - py) / (bottom - top), 0, 1),
  };
}

const geometry = (clip) => [clip.start, clip.track, clip.offset, clip.len];
const eligible = (g) => g.w >= 22 && g.bottom - g.top >= 6;

export function playlistAutomation(app, state, invalidate) {
  const { store } = app;
  let hover = null;
  const enabled = () => state.tool === 'draw' || state.tool === 'paint';
  function clear() {
    if (hover) { hover = null; hint.clear(); invalidate(); }
  }
  function signal(text) {
    if (text) hint.set(text);
  }
  function label(a, i, bend) {
    const pt = a.points[i];
    if (bend) return SHAPES[pt.curve || 'linear'] + ' · ' +
      (isPeriodic(pt.curve) ? (pt.cycles || 4) + ' divisions' : Math.round((pt.tension || 0) * 100) + '% bend');
    return formatPosition(pt.x, store.barSteps) + ' · ' + displayLevel(store, a.target, pt.y);
  }
  function markers(a, g) {
    return curveAnchors(a.points, g, { cursor: -1, mode: state.tool === 'draw' ? 'points' : 'steps' });
  }

  function draw(ctx, c, source, x, y, height, scale, width, colors, drag) {
    const editing = drag?.type === 'curve' && drag.source === source;
    const a = editing && drag.draft ? drag.draft : source;
    const g = view(c, x, y, height, scale, width);
    ctx.beginPath();
    if (!curvePath(ctx, a.points, g.start, g.end, g.left, g.right, g.top, g.bottom)) return;
    ctx.strokeStyle = colors.note;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineTo(g.right, y + height); ctx.lineTo(g.left, y + height); ctx.closePath();
    ctx.fillStyle = rgba(a.color, 0.18);
    ctx.fill();
    ctx.lineWidth = 1;
    if (!enabled() || !eligible(g) || (!editing && hover?.c !== c && !state.selection.has(c.id))) return;
    const active = editing ? drag : hover;
    for (const point of markers(a, g)) {
      const { x, y, kind, index } = point;
      const hot = active?.c === c && active.index === index && active.kind === kind;
      const r = hot ? 4.5 : 3.2;
      ctx.beginPath();
      if (kind === 'point') ctx.arc(x, y, r, 0, Math.PI * 2);
      else { ctx.moveTo(x - r, y); ctx.lineTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.closePath(); }
      ctx.fillStyle = hot ? colors.selected : kind === 'point' ? colors.note : colors.body;
      ctx.strokeStyle = hot || kind === 'point' ? colors.body : colors.note;
      ctx.fill(); ctx.stroke();
    }
  }

  function pick(c, x, y, height, scale, width, px, py) {
    if (!enabled() || c?.type !== 'auto' || py < y) return null;
    const a = store.automation(c.autoId);
    if (!a) return null;
    const g = view(c, x, y, height, scale, width);
    const anchor = eligible(g) && anchorAt(markers(a, g), px, py, 6);
    return { c, g, a, index: anchor?.index, kind: anchor?.kind ?? 'body', px, py };
  }
  function point(hit) {
    if (!hit) { clear(); return; }
    if (hover?.c !== hit.c || hover.index !== hit.index || hover.kind !== hit.kind) invalidate();
    hover = hit;
    if (state.tool === 'paint') signal('Drag to draw automation · Shift for held steps');
    else if (hit.kind === 'body') signal('Right-click to add a point · Shift + right-click to split the curve');
    else signal(label(hit.a, hit.index, hit.kind === 'handle') + (hit.kind === 'handle'
      ? ' · Drag to change · Right-click to reset' : ' · Drag to move · Right-click for options'));
  }

  function valid(drag) {
    const { c, source, points, initial } = drag;
    return store.automation(c.autoId) === source && source.points === points &&
      store.project.playlist.clips.includes(c) && geometry(c).every((v, i) => v === initial[i]);
  }
  function apply(drag, draft) {
    if (!draft || !valid(drag)) return;
    if (draft.points.length === drag.points.length && draft.points.every((pt, i) => pt === drag.points[i])) return;
    store.transaction(() => { drag.source.points = draft.points; });
    store.emit('playlist');
  }

  function menu(drag, e) {
    const { a, index, c } = drag;
    const segment = Math.max(0, index - 1);
    showMenu([
      { title: label(a, index, false) },
      { label: 'Edit point…', action: () => { if (valid(drag)) app.actions.openAutomation(c.autoId, index); } },
      { label: 'Delete point', disabled: a.points.length <= 2, action: () => {
        if (valid(drag)) apply(drag, removePoints(a, [index]));
      } },
      { separator: true },
      { title: 'Segment to point ' + (segment + 2) },
      ...CURVES.map((curve) => ({
        label: SHAPES[curve], disabled: a.points.length < 2, checked: (a.points[segment].curve || 'linear') === curve,
        action: () => { if (valid(drag)) apply(drag, shapePoints(a, [segment], { curve })); },
      })),
    ], e.clientX, e.clientY);
  }

  function begin(hit, e, step, snap) {
    const { a, g, c, kind, index, py } = hit;
    const right = e.button === 2;
    const paint = state.tool === 'paint' && !right;
    const lo = g.offset, hi = Math.min(a.len, lo + c.len);
    if (!right && !paint && kind === 'body') return null;
    if (lo > hi || !eligible(g)) {
      if (right || paint) app.actions.openAutomation(c.autoId);
      return false;
    }
    const drag = { ...hit, type: 'curve', source: a, initial: geometry(c), points: a.points,
      lo, hi, step, y: e.clientY, paint, cell: snap || Math.max(1 / 96, 3 / g.scale) };
    clear();
    if (right && !e.shiftKey && kind === 'point') { menu(drag, e); return false; }
    if (right && !e.shiftKey && kind === 'handle') {
      apply(drag, shapePoints(a, [index], isPeriodic(a.points[index].curve) ? { cycles: 4 } : { tension: 0 }));
      return false;
    }
    const x = clamp(snapRound(step - c.start + lo, snap), lo, hi);
    if (paint) {
      drag.last = { x, y: g.level(py) };
      move(drag, e, step, snap);
    } else if (right) {
      const added = insertPoint(a, x, e.shiftKey ? null : g.level(py));
      drag.a = drag.draft = { ...a, points: added.points };
      drag.index = added.index;
      drag.kind = 'point';
    }
    invalidate();
    return drag;
  }

  function move(drag, e, step, snap) {
    if (drag.failed) return;
    const { a, c, g, lo, hi, index } = drag;
    const dx = step - drag.step, dy = e.clientY - drag.y;
    const ctrl = e.ctrlKey || e.metaKey;
    try {
      if (drag.paint) {
        const next = { x: clamp(snapRound(step - c.start + lo, snap), lo, hi), y: g.level(drag.py + dy) };
        const painted = paintCurve(drag.draft ?? a, drag.last, next, drag.cell, e.shiftKey);
        drag.draft = { ...a, points: painted.points };
        drag.index = painted.index;
        drag.last = next;
      } else if (drag.kind === 'handle') {
        drag.draft = dy ? { ...a, ...bendSegment(a, index, dy, ctrl) } : null;
      } else {
        const pt = a.points[index];
        const at = ctrl || Math.abs(dx * g.scale) < 1 ? pt.x : clamp(snapRound(pt.x + dx, snap), lo, hi);
        drag.draft = { ...a, ...movePoints(a, [index], at - pt.x, e.shiftKey ? 0 : -dy / (g.bottom - g.top)) };
      }
      signal(label(drag.draft ?? a, drag.index, !drag.paint && drag.kind === 'handle'));
    } catch (error) {
      drag.failed = true;
      drag.draft = null;
      showToast(error.message);
    }
  }

  function end(drag, commit) {
    hint.clear();
    if (commit) apply(drag, drag.draft);
    invalidate();
  }
  return { draw, pick, point, begin, move, end, clear, valid };
}
