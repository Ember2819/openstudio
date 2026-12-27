import { h, clamp, COLORS } from '../util.js';
import { playlistSolo } from '../timeline.js';
import { icon } from './icons.js';
import { promptDialog } from './dialog.js';
import { showMenu, showMenuBelow } from './menu.js';
import { pickTrack } from './trackpicker.js';
import { mixerRouteItems } from './routemenu.js';

const TRACK_COLORS = ['#7d3672', '#6a7b8b', '#638a6d', '#547b78', '#7c5769', '#8e7068', '#6c4f85', '#628986', '#8b7464'];

// Header elements survive in-place changes from either the editor or MCP.
// A single tab stop gives access to all lanes and controls with the arrow keys.
export function createTrackHeaders(store, host, { select, reveal }) {
  const rows = new Map();
  const audio = new Set(), pinned = new Map();
  let isolated = false;
  const lanes = () => store.project.playlist.tracks;
  let tabStop;

  function setFocus(button) {
    if (button === tabStop) return;
    if (tabStop) tabStop.tabIndex = -1;
    tabStop = button;
    tabStop.tabIndex = 0;
  }
  function row(index) {
    const track = () => lanes()[index];
    const change = (fn) => {
      store.checkpoint();
      fn(track());
      store.emit('playlist');
    };
    const rename = async () => {
      const t = track();
      const name = (await promptDialog('Rename track', t.name))?.trim();
      if (name && track() === t && name !== t.name) change((t) => { t.name = name; });
    };
    const setOutput = (destination) => {
      if ((track().mixer || 0) !== destination) change((t) => { t.mixer = destination; });
    };
    const routes = () => mixerRouteItems(store.project.mixer.map((m) => m.name), track().mixer || 0, setOutput);
    const toggleMute = () => change((t) => { t.mute = !t.mute; });
    const toggleSolo = (exclusive) => change((t) => {
      if (exclusive) for (const other of lanes()) other.solo = other === t;
      else t.solo = !t.solo;
    });
    const menu = () => {
      const t = track();
      const used = store.project.playlist.clips.some((c) => c.track === index);
      return [
        { label: 'Select clips on track', disabled: !used, action: () => select(index, false) },
        { label: 'Rename…', action: rename },
        { label: 'Color', submenu: COLORS.concat(TRACK_COLORS).map((color) => ({
          label: ' ', swatch: color, action: () => change((t) => { t.color = color; }),
        })) },
        { label: pinned.has(index) ? 'Default audio output' : 'Audio output', submenu: routes },
        ...(pinned.has(index) ? [{ label: 'Make all clips follow track output', action: () => change(() => {
          for (const c of store.project.playlist.clips) if (c.track === index && c.type === 'audio') delete c.mixer;
        }) }] : []),
        { separator: true },
        { label: 'Mute', checked: !!t.mute, action: toggleMute },
        { label: 'Solo', checked: !!t.solo, action: () => toggleSolo(false) },
        { label: 'Solo only this track', action: () => toggleSolo(true) },
        { label: 'Clear all solos', disabled: !playlistSolo(store.project),
          action: () => change(() => { for (const t of lanes()) t.solo = false; }) },
        { separator: true },
        { label: 'Clear track', disabled: !used, action: () => change(() => {
          const p = store.project.playlist;
          p.clips = p.clips.filter((c) => c.track !== index);
        }) },
      ];
    };
    const button = (cls, hint, content, onClick) => h('button', { class: cls, 'data-hint': hint, tabIndex: -1, onClick }, content);
    const number = h('span', { class: 'pl-track-number' }, String(index + 1).padStart(2, '0'));
    const name = h('span', { class: 'pl-head-name' });
    const title = button('pl-track-title', 'Select track clips · Shift to add · Double-click to rename', [number, name], (e) => select(index, e.shiftKey));
    title.addEventListener('dblclick', rename);
    const mute = button('pl-mute', 'Mute track', 'M', toggleMute);
    const solo = button('pl-solo', 'Solo track · Shift-click to hear only this track', 'S', (e) => toggleSolo(e.shiftKey));
    const route = button('pl-route', 'Audio clip output', '', () => {
      pickTrack(store, (pinned.has(index) ? 'Default output for ' : 'Audio output for ') + track().name, { current: track().mixer }, setOutput);
    });
    route.setAttribute('aria-haspopup', 'dialog');
    const more = button('pl-more', 'Track options', icon('more'), () => showMenuBelow(more, menu()));
    const el = h('div', { class: 'pl-head', dataset: { track: index }, role: 'group' },
      title, h('div', { class: 'pl-track-buttons' }, mute, solo, route, more));
    const controls = [title, mute, solo, route, more];
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(menu(), e.clientX, e.clientY); });
    el.addEventListener('focusin', (e) => { setFocus(e.target); reveal(index); });
    el.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const n = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: lanes().length - 1 }[e.key];
      const i = controls.indexOf(e.target);
      if (i < 0 || (n == null && !dir && e.key !== 'F2')) return;
      e.stopPropagation(); e.preventDefault();
      if (e.key === 'F2') { rename(); return; }
      const next = ensure(clamp(n ?? index, 0, lanes().length - 1)).controls;
      let j = i;
      if (dir) {
        do { j = (j + dir + controls.length) % controls.length; } while (next[j].hidden);
      }
      (next[j].hidden ? next[0] : next[j]).focus({ preventScroll: true });
    });
    el.style.top = `calc(${index} * var(--track-height, 56px))`;
    let previous;
    return { el, controls, refresh() {
      const hasAudio = audio.has(index), count = pinned.get(index) || 0;
      const t = track();
      const state = [t.name, t.color, t.mute, t.solo, t.mixer, isolated, hasAudio, count];
      if (previous && state.every((v, i) => v === previous[i])) return;
      previous = state;
      name.textContent = t.name;
      number.hidden = t.name === `Track ${index + 1}`;
      el.setAttribute('aria-label', t.name);
      title.setAttribute('aria-label', `Select clips on ${t.name}`);
      el.style.setProperty('--tc', t.color || 'transparent');
      el.classList.toggle('dim', !!t.mute || (isolated && !t.solo));
      for (const [b, label, on] of [[mute, 'Mute', t.mute], [solo, 'Solo', t.solo]]) {
        b.setAttribute('aria-pressed', String(!!on));
        b.setAttribute('aria-label', `${label} ${t.name}`);
      }
      route.hidden = !hasAudio && !t.mixer;
      if (route.hidden && tabStop === route) setFocus(title);
      route.textContent = t.mixer ? `FX ${t.mixer}` : 'Main';
      route.classList.toggle('overrides', !!count);
      route.dataset.hint = count ? `Default audio output · ${count} clip${count === 1 ? ' has its' : 's have their'} own output` : 'Audio clip output';
      route.setAttribute('aria-label', count ? `${route.dataset.hint}, ${t.name}, ${route.textContent}` : `Audio output of ${t.name}, ${route.textContent}`);
      more.setAttribute('aria-label', `${t.name} options`);
    } };
  }

  // Keep one tab stop alive even if it leaves the viewport. Keyboard
  // jumps create their destination before moving focus, which triggers reveal.
  function ensure(i) {
    if (rows.has(i)) return rows.get(i);
    let next = Infinity;
    for (const j of rows.keys()) if (j > i && j < next) next = j;
    const entry = row(i);
    rows.set(i, entry);
    entry.refresh();
    host.insertBefore(entry.el, rows.get(next)?.el ?? null);
    return entry;
  }

  let low = -1, high = -1;
  function display(top, height, view) {
    const first = Math.max(0, Math.floor(top / height) - 3);
    const end = Math.min(lanes().length, Math.ceil((top + view) / height) + 3);
    if (low === first && high === end) return;
    low = first;
    high = end;
    for (const [i, entry] of rows) {
      if ((i >= low && i < high) || entry.controls.includes(tabStop)) continue;
      entry.el.remove();
      rows.delete(i);
    }
    for (let i = low; i < high; i++) ensure(i);
  }

  function refresh() {
    isolated = playlistSolo(store.project);
    audio.clear();
    pinned.clear();
    for (const c of store.project.playlist.clips) {
      if (c.type !== 'audio') continue;
      audio.add(c.track);
      if (c.mixer != null) pinned.set(c.track, (pinned.get(c.track) || 0) + 1);
    }
    if (!tabStop) setFocus(ensure(0).controls[0]);
    for (const entry of rows.values()) entry.refresh();
  }
  function selectRelative(from, offset, extend) {
    const to = clamp(from + offset, 0, lanes().length - 1);
    ensure(to).controls[0].focus({ preventScroll: true });
    if (extend) select(from, true);
    select(to, extend);
  }
  return { refresh, display, selectRelative };
}
