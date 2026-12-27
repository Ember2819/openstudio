import { clamp, h } from '../util.js';
import { MAX_STEP } from '../timeline.js';
import { clipBounds } from '../clipedit.js';
import { editTime } from '../timeedit.js';
import { addMarker, markerRegions, markers, removeMarker } from '../playlistops.js';
import { watchProject } from '../projectio.js';
import { formatPosition } from '../musicaltime.js';
import { showMenu, showMenuBelow } from './menu.js';
import { promptDialog } from './dialog.js';
import { timeRangeDialog } from './timerange.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';

export function createPlaylistTime(app, state, scroller) {
  const { store, transport } = app;
  const label = h('span', {}, 'Range');
  const button = h('button', { class: 'tbtn pl-range', 'aria-haspopup': 'menu', onClick: () => menu() },
    icon('range'), label);
  const position = (step) => formatPosition(step, store.barSteps);
  const describe = (range) => position(range.start) + ' – ' + position(range.end);
  const selection = () => clipBounds(store.project.playlist.clips.filter((c) => state.selection.has(c.id)));
  const stale = () => showToast('The project changed. Open the command again.');
  const recording = () => app.recorder?.capturing || (transport.recording && transport.playing);
  const enable = (range) => {
    if (!range || !transport.punch) transport.setLoop(!!range && range.end - range.start > 0.001);
  };

  function refresh(range) {
    const name = range ? (transport.punch ? 'Punch ' : '') + describe(range) : 'Range';
    if (label.textContent === name && button.dataset.hint) return;
    label.textContent = name;
    button.classList.toggle('on', !!range);
    button.classList.toggle('punch', transport.punch);
    const title = 'Playlist time range' + (range ? ' ' + name : '');
    button.setAttribute('aria-label', title);
    button.dataset.hint = title + ' — Set, repeat, insert or delete time across all tracks';
  }

  function reveal(step) {
    const x = step * state.scale, w = scroller.clientWidth;
    if (x < scroller.scrollLeft || x > scroller.scrollLeft + w - 20) scroller.scrollLeft = Math.max(0, x - 20);
  }

  function setRange(range) {
    store.transaction(() => { store.project.loop = range; });
    store.emit('loop');
    enable(range);
    if (range) reveal(range.start);
  }

  async function exactRange() {
    const current = watchProject(store);
    const span = selection(), bar = store.barSteps;
    const start = Math.min(MAX_STEP - bar, Math.floor(transport.position() / bar) * bar);
    const range = store.project.loop || span || { start, end: start + bar };
    const result = await timeRangeDialog(range, bar, transport.songTempo);
    if (!result) return;
    if (!current()) return stale();
    setRange(result);
  }

  function edit(action) {
    const range = store.project.loop;
    if (!range) return showToast('Shift-drag on the Playlist ruler to select a time range.');
    if (recording()) return showToast('Finish recording before editing the timeline.');
    try {
      const result = editTime(store, action, range.start, range.end);
      state.selection = new Set(result.copies);
      if (!result.loop) enable(null);
      reveal(result.loop?.start ?? range.start);
      const verb = { insert: 'Inserted space', delete: 'Deleted time', duplicate: 'Repeated section' }[action];
      showToast(verb + ' across all tracks · ' + describe(range) + ' · Ctrl+Z to undo');
    } catch (error) {
      showToast(error.message);
    }
  }

  async function nameMarker(marker, step) {
    const current = watchProject(store);
    const name = marker ? await promptDialog('Rename marker', marker.name)
      : await promptDialog('Add marker at ' + position(step), 'Marker ' + (store.project.markers.length + 1));
    if (!name?.trim() || name.trim() === marker?.name) return;
    if (!current() || marker && !store.project.markers.includes(marker)) return stale();
    store.transaction(() => {
      if (marker) { marker.name = name.trim(); delete marker.section; }
      else addMarker(store, step, name.trim());
    });
    store.emit('playlist');
  }

  function moveMarker(marker, step) {
    if (!store.project.markers.includes(marker)) return;
    store.transaction(() => { marker.step = step; });
    store.emit('playlist');
  }

  function menu(event, step = transport.position(), marker) {
    const p = store.project, list = markers(store), range = p.loop, selected = selection();
    const disabled = !range || !!recording();
    const items = [
      ...(marker ? [
        { label: 'Rename “' + marker.name + '”…', action: () => nameMarker(marker) },
        { label: 'Delete “' + marker.name + '”', action: () => {
          if (!store.project.markers.includes(marker)) return stale();
          store.transaction(() => removeMarker(store, marker.id));
          store.emit('playlist');
        } },
        { separator: true },
      ] : []),
      { label: 'Set time range…', shortcut: 'Ctrl+Shift+L', action: exactRange },
      { label: 'Loop selected clips', disabled: !selected, action: () => setRange({ start: selected.start, end: selected.end }) },
      { label: 'Loop between markers', disabled: !list.length, submenu: markerRegions(store, list).map(({ marker, next, loop }) => ({
        label: marker.name + ' → ' + (next?.name ?? 'end'), disabled: !loop, action: () => setRange(loop),
      })) },
      { label: 'Punch in / out at range', disabled, checked: transport.punch, action: () => {
        transport.setPunch(!transport.punch);
        if (transport.punch) showToast('Arm Record and press Play to punch in and out. Turn on Loop for repeated takes.');
      } },
      { label: 'Clear range', disabled: !range, action: () => setRange(null) },
      { separator: true },
      { title: 'All tracks' + (range ? '   ' + describe(range) : '') },
      { label: 'Insert space', shortcut: 'Ctrl+Insert', disabled, action: () => edit('insert') },
      { label: 'Duplicate time', shortcut: 'Ctrl+Shift+B', disabled, action: () => edit('duplicate') },
      { label: 'Delete time', shortcut: 'Ctrl+Delete', disabled, action: () => edit('delete') },
      { separator: true },
      { label: 'Add marker at ' + position(step) + '…', action: () => nameMarker(null, step) },
      { label: 'Jump to marker', disabled: !list.length, submenu: list.map((m) => ({
        label: m.name, shortcut: position(m.step), action: () => { transport.seek(m.step); reveal(m.step); },
      })) },
    ];
    const current = watchProject(store);
    const guard = (rows) => rows.map((row) => {
      if (row.submenu) return { ...row, submenu: guard(row.submenu) };
      if (!row.action) return row;
      return { ...row, action: () => current() && store.project === p ? row.action() : stale() };
    });
    if (event) showMenu(guard(items), event.clientX, event.clientY);
    else showMenuBelow(button, guard(items));
  }

  function key(e) {
    if (e.isComposing) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    const range = store.project.loop;
    if (e.altKey && !ctrl && !e.shiftKey && e.code === 'KeyT') {
      if (!e.repeat) nameMarker(null, transport.position());
      return true;
    }
    if (!ctrl || e.altKey) return false;
    if (e.shiftKey && e.code === 'KeyL') {
      if (!e.repeat) exactRange();
      return true;
    }
    const action = e.key === 'Delete' ? 'delete' : e.key === 'Insert' ? 'insert'
      : e.code === 'KeyB' && e.shiftKey ? 'duplicate' : null;
    if (action) {
      if (!e.repeat) edit(action);
      return true;
    }
    if (range && !e.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const width = range.end - range.start;
      const start = clamp(range.start + (e.key === 'ArrowLeft' ? -width : width), 0, MAX_STEP - width);
      if (start !== range.start) setRange({ start, end: start + width });
      return true;
    }
    return false;
  }

  refresh(store.project.loop);
  return { button, refresh, key, menu, setRange, nameMarker, moveMarker };
}
