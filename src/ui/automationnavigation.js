import { clamp } from '../util.js';
import { clipMuted } from '../timeline.js';
import { snapRound } from './snap.js';
import { insertPoint, movePoints } from '../automationedit.js';

/** A source can have overlapping and trimmed instances. Seek into the
 * closest audible one which actually contains the requested source time. */
export function sourcePlacement(project, id, step, now) {
  let distance = Infinity, result = null;
  for (const clip of project.playlist.clips) {
    if (clip.type !== 'auto' || clip.autoId !== id || clipMuted(project, clip, false)) continue;
    const relative = step - (clip.offset || 0);
    if (relative < -1e-6 || relative > clip.len + 1e-6) continue;
    const pos = clip.start + clamp(relative, 0, clip.len);
    const d = Math.abs(now - pos);
    if (d < distance) { result = pos; distance = d; }
  }
  return result;
}

export function zoomWindow(len, view, factor, anchor) {
  if (!factor) return null;
  const start = view?.start ?? 0, span = (view?.end ?? len) - start;
  const next = clamp(span / factor, Math.min(1 / 16, len), len);
  if (next >= len) return null;
  const offset = clamp((anchor - start) / span, 0, 1);
  return visibleWindow(len, start + offset * (span - next), next);
}

export function visibleWindow(len, start, span) {
  if (span >= len) return null;
  start = clamp(start, 0, len - span);
  return { start, end: Math.min(len, start + span) };
}

export function installAutomationKeys(grid, state, ops) {
  grid.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    const { cancel, copy, paste, remove, selectAll, visit, openPointMenu, editLevel, commit, read, zoom } = ops;
    const handle = () => { e.preventDefault(); e.stopPropagation(); };
    if (key === 'escape') {
      handle();
      if (!cancel()) visit(state.cursor);
      return;
    }
    const a = read(), scale = ops.grid();
    if (!a || !scale || state.drag) return;
    if (ctrl && !e.altKey && !e.shiftKey) {
      if (key === 'a') { handle(); selectAll(); return; }
      if (key === 'c') { handle(); copy(); return; }
      if (key === 'v') { handle(); paste(); return; }
      if (key === '0') { handle(); zoom(0); return; }
    }
    const direction = Number(key === 'arrowright') - Number(key === 'arrowleft');
    const vertical = Number(key === 'arrowup') - Number(key === 'arrowdown');
    const current = a.points[state.cursor];
    if (direction && !e.shiftKey && !e.altKey) {
      handle(); visit(state.cursor + direction, ctrl); return;
    }
    if (ctrl) return;
    if (key === 'home' || key === 'end') {
      handle(); visit(key === 'home' ? 0 : a.points.length - 1, e.shiftKey);
    } else if (direction || vertical) {
      handle();
      const step = e.altKey ? 1 / 96 : scale.snap || 1;
      const diff = vertical * (e.shiftKey ? 0.001 : 0.01);
      commit(movePoints(a, state.selection, direction * step, diff, state.slide));
    } else if (key === 'delete' || key === 'backspace') {
      handle(); if (!e.repeat) remove();
    } else if (key === 'insert') {
      handle();
      if (e.repeat) return;
      const following = a.points[state.cursor + 1];
      const lo = following ? current.x : a.points[state.cursor - 1]?.x ?? 0;
      const hi = following?.x ?? current.x;
      const mid = (lo + hi) * 0.5, at = snapRound(mid, scale.snap);
      commit(insertPoint(a, at > lo && at < hi ? at : mid));
    } else if (key === 'enter') { handle(); editLevel(); }
    else if (key === 'contextmenu' || key === 'f10' && e.shiftKey) { handle(); openPointMenu(); }
    else if (key === 'f2') { handle(); ops.rename(); }
    else if (key === '+' || key === '=' || key === '-') { handle(); zoom(key === '-' ? 0.5 : 2); }
  });
}
