import { clamp } from '../util.js';
import { rackOffset } from './rackgrid.js';

// Keep focus on a stable grid node. Pads are replaced in blocks during
// horizontal scrolling and rows are replaced by project undo/redo.
export function installRackCursor({ grid, scroll, header, store, rows, viewport, resizeGrid, toggleStep, openRoll }) {
  let step = 0, active = null;
  const current = () => rows.get(store.project.selected.channel);

  function refresh() {
    const { first, end, count } = viewport();
    step = clamp(step, 0, count - 1);
    const row = current();
    const cell = !row ? null : !row.preview.hidden ? row.preview
      : step >= first && step < end ? row.pads.children[step - first] : null;
    if (cell === active) return;
    active?.classList.remove('cursor');
    active = cell;
    if (cell) {
      cell.classList.add('cursor');
      grid.setAttribute('aria-activedescendant', cell.id);
    } else grid.removeAttribute('aria-activedescendant');
  }

  function reveal() {
    const row = current();
    if (!row) return;
    const area = scroll.getBoundingClientRect();
    const bounds = row.row.getBoundingClientRect();
    if (bounds.top < area.top + header.offsetHeight) scroll.scrollTop += Math.floor(bounds.top - area.top - header.offsetHeight);
    const bottom = area.bottom - scroll.querySelector('.cr-graph').offsetHeight;
    if (bounds.bottom > bottom) scroll.scrollTop += Math.ceil(bounds.bottom - bottom);
    const { first, end, group } = viewport();
    if (step < first || step >= end) {
      scroll.scrollLeft = rackOffset(step, group);
      resizeGrid();
    }
    refresh();
    const pad = row.pads.children[step - viewport().first];
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const left = row.row.firstChild.getBoundingClientRect().right + 2;
    if (rect.left < left) scroll.scrollLeft += Math.floor(rect.left - left);
    if (rect.right > area.right - 8) scroll.scrollLeft += Math.ceil(rect.right - area.right + 8);
  }

  grid.addEventListener('focus', reveal);
  scroll.addEventListener('keydown', (e) => {
    if (e.target !== grid && e.target !== scroll) return;
    const row = current();
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    const { count, group } = viewport();
    const moves = {
      ArrowLeft: step - 1, ArrowRight: step + 1, Home: 0, End: count - 1,
      PageUp: step - group, PageDown: step + group,
    };
    const edit = e.key === 'Enter' || (e.target === grid && (e.key === ' ' || e.key === 'Delete') && !e.shiftKey);
    if (Object.hasOwn(moves, e.key)) step = clamp(moves[e.key], 0, count - 1);
    else if (e.target === grid && e.key === 'Escape') scroll.focus({ preventScroll: true });
    else if (edit) {
      if (!e.repeat) {
        if (!row.preview.hidden) {
          if (e.key !== 'Delete') openRoll(row.ch, step);
        } else toggleStep(row.ch.id, step, e.key === 'Delete');
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (Object.hasOwn(moves, e.key)) {
      if (e.target === grid) reveal();
      else grid.focus({ preventScroll: true });
    }
  });
  return {
    refresh, reveal,
    setStep(i) { step = i; refresh(); },
  };
}
