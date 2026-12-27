import { h, noteName } from '../util.js';
import { DRUM_KIT } from '../audio/instruments.js';
import { emptyPad, LAYER_LIMIT, makeLayer, padName, padNumber, patchPad } from '../audio/pads.js';
import { mapPadKeys } from '../padedit.js';
import { promptDialog } from './dialog.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';
import { showToast } from './toast.js';
import { createPadGrid } from './padgrid.js';
import { padControls, layerControls, kitControls } from './padcontrols.js';

const colors = [
  ['Kit color', null], ['Coral', '#dc8666'], ['Amber', '#e1a960'], ['Olive', '#a6bb64'],
  ['Teal', '#63b9ae'], ['Blue', '#89aae0'], ['Violet', '#a58ed4'], ['Rose', '#d87995'],
];
const tabs = { Pad: padControls, Layers: layerControls, Kit: kitControls };

export function createDrumPads(app, win, ch, memory) {
  const { store, input, actions } = app;
  const state = memory.get(ch.id) ?? { index: 0, full: false, tab: 'Pad', layer: 0 };
  memory.set(ch.id, state);
  const pad = () => ch.pads[state.index];
  const grid = createPadGrid(app, ch, state, { select, load, menu, edit });
  let disposed = false, changing = false;
  const active = () => !disposed && store.channel(ch.id) === ch;
  const bank = () => state.index & 16;
  const title = h('button', { class: 'dp-title', 'data-hint': 'Rename pad · F2', onClick: () => edit('rename') });
  const toggle = (key, text, label) => h('button', {
    class: 'tbtn', 'data-hint': label, onClick: () => change({ [key]: !pad()[key] }),
  }, text);
  const mute = toggle('mute', 'M', 'Mute this pad'), solo = toggle('solo', 'S', 'Solo this pad');
  const more = h('button', { class: 'tbtn', 'data-hint': 'Pad options', 'aria-haspopup': 'menu', onClick: () => showMenuBelow(more, menu()) }, icon('more'));
  const banks = ['A', 'B'].map((name, i) => h('button', {
    class: 'btn', 'aria-label': 'Bank ' + name, 'data-hint': 'Bank ' + name + (i ? ' · Page Down' : ' · Page Up'),
    onClick: () => select(state.index % 16 + i * 16),
  }, name));
  const full = h('button', {
    class: 'btn', 'data-hint': 'Always play pads at maximum velocity with a pointer or computer key',
    onClick: () => { state.full = !state.full; refreshGrid(); },
  }, 'Full velocity');
  const roll = h('button', { class: 'btn', 'data-hint': 'Open the piano roll at this pad', onClick: () => {
    app.wm.get('piano').show();
    app.emit('pianoJump', { step: 0, pitch: pad().key });
  } }, icon('pianoroll'), 'Piano roll');
  const summary = h('span', { class: 'cs-type' });
  const files = h('button', {
    class: 'btn dp-load', 'aria-haspopup': 'menu', 'data-hint': 'Load samples into the kit',
    onClick: () => showMenuBelow(files, [
      { label: 'Fill empty pads…', action: () => load('empty') },
      { label: 'Replace from ' + padNumber(state.index) + '…', action: () => load('map') },
      { label: 'Add layers to ' + padNumber(state.index) + '…', action: () => load('append') },
      { label: 'Replace with velocity layers…', action: () => load('spread') },
    ]),
  }, icon('folder'), 'Load samples', icon('chevronDown'));
  const status = h('span', { role: 'status' });
  const cancel = h('button', { class: 'btn', onClick: () => stopLearn() }, 'Cancel');
  const footer = h('div', { class: 'dp-footer' }, status, cancel);
  const controls = h('div', { class: 'dp-controls' });
  const buttons = Object.keys(tabs).map((tab) => h('button', {
    onClick: () => { state.tab = tab; refresh(); },
  }, tab));
  const el = h('div', { class: 'dp-root' },
    h('div', { class: 'dp-left' },
      h('div', { class: 'dp-bar' }, h('div', { class: 'dp-banks', role: 'group', 'aria-label': 'Pad bank' }, banks),
        full, h('div', { class: 'tb-flex' }), roll),
      grid.el, footer),
    h('div', { class: 'dp-right' },
      h('div', { class: 'dp-bar' }, title, mute, solo, more),
      h('div', { class: 'dp-tabs', role: 'group', 'aria-label': 'Drum controls' }, buttons), controls));

  function change(patch, continuous = false) {
    if (!active()) return;
    const result = patchPad(store, ch.pads, state.index, patch);
    if (!continuous) { store.setPads(ch.id, result); return; }
    // Knob gestures already own an undo frame. Keep the control and its
    // pointer capture alive while the engine follows changes to the pad.
    changing = true;
    try {
      ch.pads = result;
      store.dirty = true;
      store.emit('pads', ch.id);
    } finally { changing = false; }
  }

  function changeLayer(patch, continuous) {
    const layers = pad().layers.slice();
    layers[state.layer] = { ...layers[state.layer], ...patch };
    change({ layers }, continuous);
  }

  function select(index) {
    if (!active() || state.index === index) return;
    if ((index & 16) !== bank()) grid.stop();
    stopLearn();
    state.index = index;
    state.layer = 0;
    refresh();
  }

  async function load(mode, files) {
    stopLearn();
    const at = state.index;
    const loaded = await actions.loadPads(ch, at, mode, files);
    if (!active() || !loaded.length || state.index !== at) return;
    select(loaded[0]);
    state.tab = mode === 'append' || mode === 'spread' ? 'Layers' : 'Pad';
    state.layer = mode === 'append' ? pad().layers.length - 1 : 0;
    refresh();
  }

  function sourceItems(add) {
    return [
      { label: add ? 'Add sample layers…' : 'Load samples from this pad…', action: () => load(add ? 'append' : 'map') },
      { label: 'Drum voice', submenu: DRUM_KIT.map(({ voice, name }) => ({ label: name, action: () => {
        const layer = makeLayer({ voice });
        if (add) {
          if (pad().layers.length >= LAYER_LIMIT) return;
          state.layer = pad().layers.length;
          change({ layers: [...pad().layers, layer] });
        } else change({ name, layers: [layer] });
      } })) },
      { label: 'Project sample', disabled: !store.samples.size, submenu: () => [...store.samples].map(([id, file]) => ({
        label: file.name, action: () => load(add ? 'append' : 'map', [{ id }]),
      })) },
      ...(add ? [] : [
        { separator: true },
        { label: 'Replace with velocity layers…', action: () => load('spread') },
      ]),
    ];
  }

  async function edit(action) {
    const p = pad();
    if (action === 'rename') {
      const name = await promptDialog('Rename pad ' + padNumber(state.index), padName(store, p), 'Leave blank to use the sound name.');
      if (name != null && pad() === p) change({ name: name.trim().slice(0, 128) });
    } else if (action === 'copy') {
      const sources = new Map(p.layers.filter((l) => l.sampleId != null).map((l) => [l.sampleId, store.samples.get(l.sampleId)]));
      memory.set('copy', { config: structuredClone(p), sources });
      showToast('Copied pad ' + padNumber(state.index));
    } else if (action === 'paste') {
      const copy = memory.get('copy');
      if (!copy) return;
      if ([...copy.sources].some(([id, sample]) => store.samples.get(id) !== sample)) {
        showToast('This pad uses a sample that is no longer in the project.');
        return;
      }
      change({ ...structuredClone(copy.config), key: p.key });
    } else if (action === 'clear') change(emptyPad(p.key));
  }

  function menu() {
    return [
      { label: 'Load sound', submenu: sourceItems(false) },
      { label: 'Add layer', disabled: pad().layers.length >= LAYER_LIMIT, submenu: sourceItems(true) },
      { separator: true },
      { label: 'Rename…', shortcut: 'F2', action: () => edit('rename') },
      { label: 'Color', swatch: pad().color ?? ch.color, submenu: colors.map(([label, color]) => ({
        label, checked: color === pad().color, swatch: color ?? ch.color, action: () => change({ color }),
      })) },
      { label: 'Learn MIDI note', action: () => learn(false) },
      { label: 'Learn this bank', action: () => learn(true) },
      { separator: true },
      { label: 'Copy pad', shortcut: 'Ctrl+C', action: () => edit('copy') },
      { label: 'Paste pad', shortcut: 'Ctrl+V', disabled: !memory.has('copy'), action: () => edit('paste') },
      { label: 'Clear pad', shortcut: 'Del', action: () => edit('clear') },
    ];
  }

  let release;
  function escape(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopImmediatePropagation();
    stopLearn();
  }
  function stopLearn() {
    if (!release) return;
    release();
    release = null;
    window.removeEventListener('keydown', escape, true);
    state.listen = null;
    refreshGrid();
  }
  function learn(wholeBank) {
    stopLearn();
    if (!active()) return;
    const first = wholeBank ? bank() : state.index;
    const count = wholeBank ? 16 : 1;
    const keys = [];
    function prompt() {
      state.listen = first + keys.length;
      refreshGrid();
      status.textContent = 'Play a MIDI note for ' + padNumber(state.listen) + (count > 1 ? ' · ' + (keys.length + 1) + ' of 16' : '');
    }
    release = input.captureMidi((key) => {
      if (!active() || !win.visible || win.collapsed) { stopLearn(); return false; }
      if (keys.includes(key)) {
        status.textContent = noteName(key) + ' is taken. Play another note for ' + padNumber(state.listen) + '.';
        return true;
      }
      keys.push(key);
      if (keys.length < count) prompt();
      else {
        stopLearn();
        store.setPads(ch.id, mapPadKeys(store, ch.pads, first, keys));
        showToast(wholeBank ? 'Mapped 16 pads' : padNumber(first) + ' now plays on ' + noteName(key));
      }
      return true;
    });
    window.addEventListener('keydown', escape, true);
    prompt();
  }

  const mark = (button, on) => {
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  };
  function refreshGrid() {
    summary.textContent = ch.pads.filter((p) => p.layers.length).length + ' of 32 pads';
    mark(full, state.full);
    banks.forEach((b, i) => mark(b, bank() === i * 16));
    cancel.hidden = !release;
    footer.classList.toggle('learning', !!release);
    if (!release) status.textContent = 'Drop files onto pads · Shift-drop to add layers';
    grid.refresh();
  }

  function refresh() {
    const p = pad();
    state.layer = Math.max(0, Math.min(state.layer, p.layers.length - 1));
    refreshGrid();
    title.replaceChildren(h('span', {}, padNumber(state.index)), h('strong', {}, padName(store, p) || 'Empty pad'), icon('pencil'));
    mark(mute, p.mute);
    mark(solo, p.solo);
    buttons.forEach((b, i) => mark(b, Object.keys(tabs)[i] === state.tab));
    buttons[1].textContent = 'Layers · ' + p.layers.length;
    const focus = controls.contains(document.activeElement) ? document.activeElement.dataset.field : null;
    controls.replaceChildren(...tabs[state.tab]({ store, actions, ch, pad: p, state, change, changeLayer, sourceItems, learn, load, refresh }));
    const layer = controls.querySelector('.dp-layer[aria-pressed=true]');
    if (layer) {
      const list = layer.parentNode;
      list.scrollTop = layer.offsetTop - (list.clientHeight - layer.offsetHeight) / 2;
    }
    if (focus) (controls.querySelector(`[data-field="${focus}"]`) ?? controls.querySelector('button, select'))?.focus({ preventScroll: true });
  }

  function stop() { grid.stop(); stopLearn(); }
  window.addEventListener('blur', stop);
  const off = [
    store.on('pads', (id) => { if (ch.id === id && !changing) { stopLearn(); refresh(); } }),
    store.on('mixer', () => { if (state.tab === 'Pad') refresh(); }),
    app.on('selectPad', ({ id, index }) => { if (id === ch.id) select(index); }),
    win.on('hide', stop), win.on('collapse', stop),
  ];
  refresh();
  return {
    el, summary, files,
    syncParams() {
      if (state.tab !== 'Kit') return;
      for (const knob of controls.querySelectorAll('.knob')) knob.setValue(ch.params[knob.dataset.field]);
      const velocity = controls.querySelector('[data-field="velocity"]');
      if (velocity) velocity.value = String(+ch.params.velocity);
    },
    update: grid.update,
    dispose() {
      disposed = true;
      off.forEach((f) => f());
      window.removeEventListener('blur', stop);
      stop();
    },
  };
}
