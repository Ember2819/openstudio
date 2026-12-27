import { clamp, h, MAX_PITCH, noteName } from '../util.js';
import { noteFields } from '../pianoedit.js';
import { centeredPitch } from './pianoview.js';

export function revealNote(grid, note, scale, row) {
  const x = note.s * scale;
  const y = (MAX_PITCH - note.p) * row;
  if (x < grid.scrollLeft + 2 || x > grid.scrollLeft + grid.clientWidth - 10) grid.scrollLeft = x - grid.clientWidth / 3;
  if (y < grid.scrollTop || y > grid.scrollTop + grid.clientHeight - row) {
    grid.scrollTop = centeredPitch(note.p, row, grid.clientHeight);
  }
}

/** A virtual list over the canvas. Only the active option needs a DOM node,
 * and only keyboard exploration needs a sorted index of the notes. */
export function installPianoCursor({ root, grid, store, S, notes, properties, invalidate }) {
  const option = h('div', { id: 'pr-current-note', role: 'option', class: 'pr-note-cursor' });
  grid.append(option);
  grid.tabIndex = 0;
  grid.setAttribute('role', 'listbox');
  grid.setAttribute('aria-multiselectable', 'true');
  grid.setAttribute('aria-description', 'Left or right visits notes. Up or down visits chord voices. Space selects. Enter edits. Insert adds. Escape returns to playback.');
  grid.dataset.hint = 'Arrow keys to browse notes · Space to select · Enter to edit · Insert to add · Escape to return to playback';
  const focused = () => document.activeElement === grid;
  let sorted, index = 0, current = null;

  function order() {
    if (!sorted) sorted = [...notes()].sort((a, b) => a.s - b.s || a.p - b.p);
    return sorted;
  }

  function visit(i) {
    const list = order();
    index = clamp(i, 0, Math.max(0, list.length - 1));
    current = list[index] ?? null;
    if (current) revealNote(grid, current, S.px, S.rowH);
    invalidate();
  }

  function refresh(reset = false) {
    sorted = null;
    if (reset) { index = 0; current = null; }
    if (!focused()) return;
    const list = order();
    const existing = current ? list.indexOf(current) : -1;
    const selected = existing < 0 && S.selection.size ? list.indexOf(S.selection.values().next().value) : -1;
    visit(existing >= 0 ? existing : selected >= 0 ? selected : index);
  }
  grid.addEventListener('pointerdown', () => { current = null; });
  grid.addEventListener('focus', () => refresh());
  grid.addEventListener('blur', () => { grid.removeAttribute('aria-activedescendant'); invalidate(); });
  for (const event of ['selection', 'project', 'patterns']) store.on(event, () => refresh(true));
  store.on('notes', () => refresh());

  grid.addEventListener('keydown', async (e) => {
    if (!focused() || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    // Shift+arrows are the roll's musical nudge and transpose commands.
    if (e.shiftKey) return;
    const list = order();
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (current && !S.selection.has(current)) S.selection = new Set([current]);
      return; // one shared deletion and undo path in the roll
    }
    if (!['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Insert', ' ', 'Escape'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { root.focus({ preventScroll: true }); return; }
    if (e.key === 'Enter' || e.key === 'Insert') {
      if (e.repeat) return;
      const result = e.key === 'Insert' && current
        ? await properties(null, { p: current.p, s: current.s + current.l, l: current.l })
        : await properties(current);
      if (result && focused()) { current = result; refresh(); }
      return;
    }
    if (!current) return;
    if (e.key === ' ') {
      if (e.repeat) return;
      if (S.selection.has(current)) S.selection.delete(current);
      else S.selection.add(current);
      invalidate();
    } else if (e.key === 'Home') visit(0);
    else if (e.key === 'End') visit(list.length - 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') visit(index + (e.key === 'ArrowLeft' ? -1 : 1));
    else {
      const target = index + (e.key === 'ArrowUp' ? 1 : -1);
      if (list[target] && Math.abs(list[target].s - current.s) < 1e-6) visit(target);
    }
  });

  // Called on the same animation frame as the grid. Position the actual
  // accessible option over the note so highlight, name and pitch agree.
  return function drawCursor() {
    if (!focused()) { option.hidden = true; return ''; }
    if (!current) {
      option.hidden = true;
      grid.removeAttribute('aria-activedescendant');
      return 'No notes · Enter to add a note';
    }
    const f = noteFields(current, store.barSteps);
    const name = noteName(f.p);
    const selected = S.selection.has(current);
    option.hidden = false;
    option.style.left = current.s * S.px + 'px';
    option.style.top = (MAX_PITCH - current.p) * S.rowH + 'px';
    option.style.width = Math.max(4, current.l * S.px) + 'px';
    option.style.height = S.rowH + 'px';
    const label = `${name}, bar ${f.bar}, step ${f.step}, length ${f.length} steps, velocity ${f.v}%${f.sl ? ', slide' : ''}${f.m ? ', muted' : ''}`;
    option.setAttribute('aria-label', label);
    option.setAttribute('aria-selected', String(selected));
    option.setAttribute('aria-posinset', index + 1);
    option.setAttribute('aria-setsize', order().length);
    grid.setAttribute('aria-activedescendant', option.id);
    return `${name} · Bar ${f.bar}, step ${f.step} · ${f.v}%${S.selection.size ? ` · ${S.selection.size} selected` : ''}`;
  };
}
