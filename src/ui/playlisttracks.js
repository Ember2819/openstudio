import { h, clamp, COLORS } from '../util.js';
import { playlistSolo } from '../timeline.js';
import { icon } from './icons.js';
import { promptDialog } from './dialog.js';
import { showMenu, showMenuBelow } from './menu.js';
import { mixerRouteItems } from './routemenu.js';

const TRACK_COLORS = ['#7d3672', '#6a7b8b', '#638a6d', '#547b78', '#7c5769', '#8e7068', '#6c4f85', '#628986', '#8b7464'];

// Header elements survive in-place changes from either the editor or MCP.
// A single tab stop gives access to all lanes and controls with the arrow keys.
export function createTrackHeaders(store, host, { select, reveal }) {
  const rows = [];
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
    const routes = () => mixerRouteItems(store.project.mixer.map((m) => m.name), track().mixer || 0, (destination) => {
      if ((track().mixer || 0) !== destination) change((t) => { t.mixer = destination; });
    });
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
        { label: 'Audio output', submenu: routes },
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
    const route = button('pl-route', 'Audio clip output', '', () => showMenuBelow(route, routes()));
    const more = button('pl-more', 'Track options', icon('more'), () => showMenuBelow(more, menu()));
    const el = h('div', { class: 'pl-head', dataset: { track: index }, role: 'group' },
      title, h('div', { class: 'pl-track-buttons' }, mute, solo, route, more));
    const controls = [title, mute, solo, route, more];
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(menu(), e.clientX, e.clientY); });
    el.addEventListener('focusin', (e) => { setFocus(e.target); reveal(index); });
    el.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const n = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[e.key];
      const i = controls.indexOf(e.target);
      if (i < 0 || (n == null && !dir && e.key !== 'F2')) return;
      e.stopPropagation(); e.preventDefault();
      if (e.key === 'F2') { rename(); return; }
      const next = rows[clamp(n ?? index, 0, rows.length - 1)].controls;
      let j = i;
      if (dir) {
        do { j = (j + dir + controls.length) % controls.length; } while (next[j].hidden);
      }
      (next[j].hidden ? next[0] : next[j]).focus({ preventScroll: true });
    });
    host.append(el);
    let previous;
    return { controls, refresh(isolated, hasAudio) {
      const t = track();
      const state = [t.name, t.color, t.mute, t.solo, t.mixer, isolated, hasAudio];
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
      route.setAttribute('aria-label', `Audio output of ${t.name}, ${route.textContent}`);
      more.setAttribute('aria-label', `${t.name} options`);
    } };
  }

  function refresh() {
    const isolated = playlistSolo(store.project);
    const audio = new Set();
    for (const c of store.project.playlist.clips) if (c.type === 'audio') audio.add(c.track);
    if (!rows.length) {
      for (let i = 0; i < lanes().length; i++) rows.push(row(i));
      setFocus(rows[0].controls[0]);
    }
    rows.forEach((entry, i) => entry.refresh(isolated, audio.has(i)));
  }
  function selectRelative(from, offset, extend) {
    const to = clamp(from + offset, 0, rows.length - 1);
    rows[to].controls[0].focus({ preventScroll: true });
    if (extend) select(from, true);
    select(to, extend);
  }
  return { refresh, selectRelative };
}
