import { clamp, h } from '../util.js';
import { matchTracks, trackIndex } from '../tracksearch.js';
import { watchProject } from '../projectio.js';
import { icon } from './icons.js';
import { pickerDialog } from './dialog.js';
import { showToast } from './toast.js';

const HEIGHT = 36;
let sequence = 0;

export async function pickTrack(store, title, options, choose) {
  const project = store.project;
  const unchanged = watchProject(store, { selection: true });
  const entries = trackIndex(store, options);
  const id = 'track-options-' + (++sequence);
  const input = h('input', {
    class: 'cmd-field', type: 'text', placeholder: 'Number, track, input or effect…', autocomplete: 'off', spellcheck: false,
    role: 'combobox', 'aria-label': title, 'aria-controls': id, 'aria-expanded': 'true', 'aria-autocomplete': 'list',
  });
  const list = h('div', { class: 'mx-choices', role: 'listbox', id, 'aria-label': 'Mixer tracks' });
  const spacer = h('div', { class: 'mx-choices-space', role: 'presentation' });
  list.append(spacer);
  const info = h('span', { role: 'status' });
  const { done, close } = pickerDialog(title, [
    h('div', { class: 'mx-choice-heading' }, h('b', {}, title), info),
    h('div', { class: 'cmd-search' }, icon('search'), input, h('button', { 'aria-label': 'Close', onClick: () => close() }, 'Esc')),
    list,
  ], 'cmd-dialog mx-chooser');
  let rows, cursor;
  const mounted = new Map();

  function row(item, k) {
    const { i, color, name, detail } = item;
    const number = i === null ? item.short : i === 0 ? 'OUT' : String(i);
    const display = name === 'Insert ' + i && !item.used ? 'Empty insert' : name;
    const el = h('div', {
      role: 'option', id: id + '-' + k, dataset: { track: i ?? item.short.toLowerCase() }, class: 'mx-choice' + (item.used ? '' : ' free'),
      'aria-posinset': k + 1, 'aria-setsize': rows.length, 'aria-label': [number, name, detail, i === options.current && 'Current'].filter(Boolean).join(', '),
      style: { top: k * HEIGHT + 'px', height: HEIGHT + 'px', '--tc': color || 'transparent' },
      onPointerdown: (e) => e.preventDefault(), onClick: () => close(item),
    }, h('span', { class: 'mx-choice-no' }, number), h('span', { class: 'mx-choice-name', title: name }, display),
    detail ? h('span', { class: 'mx-choice-detail', title: detail }, detail) : null,
    h('span', { class: 'mx-choice-check' }, i === options.current ? '✓' : ''));
    return el;
  }

  function draw() {
    const first = Math.max(0, Math.floor(list.scrollTop / HEIGHT) - 2);
    const end = Math.min(rows.length, Math.ceil((list.scrollTop + list.clientHeight) / HEIGHT) + 2);
    for (const [k, el] of mounted) if (k !== cursor && (k < first || k >= end)) {
      mounted.delete(k);
      el.remove();
    }
    let before = null;
    for (let k = rows.length - 1; k >= 0; k--) {
      if (k !== cursor && (k < first || k >= end)) continue;
      if (!mounted.has(k)) {
        const el = row(rows[k], k);
        mounted.set(k, el);
        spacer.insertBefore(el, before);
      }
      before = mounted.get(k);
      before.setAttribute('aria-selected', String(k === cursor));
    }
    if (cursor >= 0) input.setAttribute('aria-activedescendant', id + '-' + cursor);
    else input.removeAttribute('aria-activedescendant');
  }

  function select(k) {
    cursor = rows.length ? clamp(k, 0, rows.length - 1) : -1;
    const y = cursor * HEIGHT;
    list.scrollTop = Math.max(0, Math.min(y, Math.max(list.scrollTop, y + HEIGHT - list.clientHeight)));
    draw();
  }

  function filter() {
    rows = matchTracks(entries, input.value);
    mounted.clear();
    spacer.replaceChildren();
    list.hidden = !rows.length;
    spacer.style.height = rows.length * HEIGHT + 'px';
    info.textContent = rows.length ? rows.length + (rows.length === 1 ? ' match' : ' matches') : 'No matches';
    list.scrollTop = 0;
    select(input.value.trim() ? 0 : rows.findIndex((item) => item.i === options.current));
  }

  input.addEventListener('input', filter);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const page = Math.max(1, Math.floor(list.clientHeight / HEIGHT) - 1);
    const next = { ArrowDown: cursor + 1, ArrowUp: cursor - 1, PageDown: cursor + page, PageUp: cursor - page,
      ...(input.value ? {} : { Home: 0, End: rows.length - 1 }) };
    if (e.key === 'Enter') { if (rows[cursor] && !e.repeat) close(rows[cursor]); }
    else if (Object.hasOwn(next, e.key)) select(next[e.key]);
    else return;
    e.preventDefault();
  });
  list.addEventListener('scroll', draw, { passive: true });
  const resize = new ResizeObserver(draw);
  resize.observe(list);
  filter();
  const chosen = await done;
  resize.disconnect();
  if (!chosen) return;
  if (project !== store.project || !unchanged()) return showToast('The project changed. Choose a track again.');
  choose(chosen.i);
}
