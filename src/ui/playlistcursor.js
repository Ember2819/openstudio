import { canvasList } from './accessibility.js';
import { h, clamp } from '../util.js';
import { formatPosition } from '../musicaltime.js';
import { groupOf } from '../playlistops.js';
import { nudgeClips } from '../clipplacement.js';
import { showToast } from './toast.js';

// Time order makes every clip reachable, even if two have identical geometry.
export const clipOrder = (a, b) => a.start - b.start || a.track - b.track || a.id - b.id;

/** Prefer a clip under the cursor on the next used lane. Otherwise take the
 * nearest edge, keeping chronological order when the distances tie. */
export function adjacentClip(list, index, direction) {
  const c = list[index];
  let lane = Infinity, distance = Infinity, result = index;
  for (let i = 0; i < list.length; i++) {
    const other = list[i];
    const delta = (other.track - c.track) * direction;
    if (delta <= 0 || delta > lane) continue;
    const d = Math.max(0, other.start - c.start, c.start - (other.start + other.len) + 1e-6);
    if (delta < lane || d < distance) {
      result = i;
      lane = delta;
      distance = d;
    }
  }
  return result;
}

/** Expose one virtual option at a time. A long song does not need thousands
 * of invisible DOM elements, or a position sort during a mouse drag. */
export function installPlaylistCursor({ store, root, grid, state, height, snap, look, open, edit, menu, invalidate }) {
  const active = () => document.activeElement === grid;
  const option = h('div', { role: 'option', class: 'pr-note-cursor pl-clip-cursor', hidden: true });
  canvasList(root, grid, option, 'Left and right visit clips in time order. Up and down change track. Space selects. Shift and arrows move. Enter opens. F2 edits placement. Insert adds a pattern. Escape returns to playback.');
  let sorted, index = 0, id = null;
  const clips = () => store.project.playlist.clips;
  const list = () => sorted ??= [...clips()].sort(clipOrder);
  const current = () => list()[index];

  function visit(i) {
    index = clamp(i, 0, Math.max(0, list().length - 1));
    const c = current();
    id = c?.id ?? null;
    if (c) {
      const x = c.start * state.scale, y = c.track * height();
      if (x < grid.scrollLeft || x > grid.scrollLeft + grid.clientWidth - 40)
        grid.scrollLeft = Math.max(0, x - grid.clientWidth / 4);
      if (y < grid.scrollTop + 2 || y + height() > grid.scrollTop + grid.clientHeight - 4)
        grid.scrollTop = Math.max(0, y - (grid.clientHeight - height()) / 2);
    }
    invalidate();
  }

  function refresh(reset = false) {
    sorted = null;
    if (reset) { id = null; index = 0; }
    if (!active()) return;
    let i = list().findIndex((c) => c.id === id);
    if (i < 0 && state.selection.size) i = list().findIndex((c) => state.selection.has(c.id));
    visit(i < 0 ? index : i);
  }
  function follow(clip) {
    if (!clip) return;
    id = clip.id;
    refresh();
  }

  // Mouse gestures have their own selection and preserve the normal Space
  // shortcut for starting playback. Tab deliberately enters clip navigation.
  grid.addEventListener('mousedown', (e) => e.preventDefault());
  grid.addEventListener('pointerdown', () => { id = null; });
  grid.addEventListener('focus', () => refresh());
  grid.addEventListener('blur', () => { grid.removeAttribute('aria-activedescendant'); invalidate(); });
  store.on('project', (event) => refresh(!event?.history));
  store.on('playlist', () => refresh());

  const group = (c) => groupOf(store, c).map((item) => item.id);
  function select(c) {
    if (!state.selection.has(c.id)) state.selection = new Set(group(c));
    invalidate();
  }

  grid.addEventListener('keydown', async (e) => {
    if (!active() || e.isComposing || e.altKey) return;
    const c = current();
    if (e.ctrlKey || e.metaKey) {
      if (c && !state.selection.size && !e.shiftKey && ['KeyB', 'KeyC', 'KeyX'].includes(e.code)) select(c);
      return;
    }
    const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    const context = e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10';
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (e.repeat) { e.preventDefault(); e.stopPropagation(); }
      else if (c) select(c);
      return; // share the editor's deletion path
    }
    if (!context && !arrows.includes(e.key) && !['Home', 'End', ' ', 'Enter', 'Escape', 'Insert', 'F2'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { root.focus({ preventScroll: true }); return; }
    if (e.repeat && !arrows.includes(e.key)) return;
    if (e.key === 'Insert' || !c && e.key === 'Enter') {
      follow(await edit(null, c ? { start: c.start + c.len, track: c.track } : null));
      return;
    }
    if (!c) return;
    if (context) {
      const r = grid.getBoundingClientRect();
      const x = clamp(c.start * state.scale - grid.scrollLeft, 0, grid.clientWidth - 24);
      const y = clamp(c.track * height() - grid.scrollTop, 0, grid.clientHeight - 24);
      menu(c, r.left + x + 10, r.top + y + 18);
    } else if (e.key === ' ') {
      const toggle = state.selection.has(c.id) ? 'delete' : 'add';
      for (const id of e.shiftKey ? [c.id] : group(c)) state.selection[toggle](id);
      invalidate();
    } else if (e.key === 'Enter') open(c);
    else if (e.key === 'F2') follow(await edit(c));
    else if (e.key === 'Home') visit(0);
    else if (e.key === 'End') visit(list().length - 1);
    else {
      const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
      const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
      if (!e.shiftKey) visit(dx ? index + dx : adjacentClip(list(), index, dy));
      else {
        select(c);
        const moving = clips().filter((item) => state.selection.has(item.id));
        try { nudgeClips(store, moving, dx * (snap() || 1), dy); }
        catch (error) { showToast(error.message); }
      }
    }
  });

  function draw() {
    if (!active()) { option.hidden = true; return ''; }
    const clip = current();
    if (!clip) {
      option.hidden = true;
      grid.removeAttribute('aria-activedescendant');
      return 'No clips · Enter to place a pattern';
    }
    const { start, track, len, id, offset } = clip;
    const { name, muted } = look(clip) || { name: 'Unavailable clip' };
    const type = { pattern: 'Pattern', audio: 'Audio', auto: 'Automation' }[clip.type || 'pattern'];
    const lane = store.project.playlist.tracks[track].name;
    const line = lane === 'Track ' + (track + 1) ? lane : 'Track ' + (track + 1) + ', ' + lane;
    const [bar, step] = formatPosition(start, store.barSteps).split(':');
    const length = +len.toFixed(6);
    const details = [type + ' ' + name, line, 'bar ' + bar, 'step ' + step, 'length ' + length + ' steps'];
    if (offset) details.push('offset ' + +offset.toFixed(6) + ' steps');
    if (clip.mixer != null) details.push('output ' + (clip.mixer ? 'insert ' + clip.mixer : 'master'));
    if (clip.pan) details.push('pan ' + Math.round(Math.abs(clip.pan) * 100) + '% ' + (clip.pan < 0 ? 'left' : 'right'));
    if (clip.takeGroup) details.push('Shift T compares takes');
    if (clip.group) details.push('grouped');
    if (muted) details.push('muted');
    option.id = 'pl-clip-' + id;
    option.hidden = false;
    option.style.left = start * state.scale + 'px';
    option.style.top = track * height() + 1 + 'px';
    option.style.width = Math.max(4, len * state.scale) + 'px';
    option.style.height = height() - 2 + 'px';
    option.setAttribute('aria-label', details.join(', '));
    option.setAttribute('aria-selected', String(state.selection.has(id)));
    option.setAttribute('aria-posinset', index + 1);
    option.setAttribute('aria-setsize', list().length);
    grid.setAttribute('aria-activedescendant', option.id);
    return name + ' · ' + lane + ' · ' + bar + ':' + step + ' · ' + length + ' steps' + (muted ? ' · Muted' : '');
  }
  return { draw, follow, active, focused: () => active() ? current() : null, track: () => active() ? current()?.track : null };
}
