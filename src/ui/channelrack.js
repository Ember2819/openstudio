import { instructions } from './accessibility.js';
import { h, COLORS, clamp } from '../util.js';
import { noteStep } from '../stepedit.js';
import { MAX_EDIT_NOTES } from '../notetools.js';
import { messageDialog } from './dialog.js';
import { acceptsAudio, droppedAudio } from '../samples.js';
import { icon } from './icons.js';
import { createKnob } from './knob.js';
import { showMenu, showMenuBelow } from './menu.js';
import { barSteps, beatSteps, MIXER_TRACKS } from '../state.js';
import { overlayScrollbars } from './scrollbars.js';
import { appearance } from '../theme.js';
import { drawRackPreview, previewTarget, rackNotes } from './rackpreview.js';
import { previewGrid, rackOffset, rackRange, PAD_WIDTH, PAD_GAP, BEAT_GAP } from './rackgrid.js';
import { rackSelection } from './rackselection.js';
import { installRackCursor } from './rackcursor.js';
import { installStepGraph } from './stepgraph.js';
import { pickTrack } from './trackpicker.js';
import { mixerRouteItems as routeMenuItems } from './routemenu.js';

const TYPE_ICON = { pads: 'drum', drum: 'drum', synth: 'synth', fm: 'synth', organ: 'keys', pluck: 'wave', sfx: 'wave', sampler: 'sampler', sf: 'piano' };

const channelIcon = (ch) => ch.type === 'sf' && ch.bank === 128 ? 'drum' : TYPE_ICON[ch.type] || 'synth';

export function createChannelRack(app) {
  const { store, wm, transport, engine, actions } = app;
  const BAR = () => barSteps(store.project); // steps per bar / beat in the project's time signature
  const BEAT = () => beatSteps(store.project);

  const win = wm.create({
    id: 'rack', title: 'Channel rack', icon: 'channelrack', minW: 420, minH: 140,
    rect: () => ({ x: 14, y: 14, w: 700, h: 372 }),
    visible: true,
  });

  // title-bar extras: steps selector
  const stepsLabel = h('span', {}, '16');
  const stepsBtn = h('button', { class: 'cr-steps', 'data-hint': 'Pattern length in steps' }, stepsLabel, h('span', { class: 'caret' }, ' ▼'));
  stepsBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  stepsBtn.addEventListener('click', () => {
    const pat = store.currentPattern;
    const min = Math.ceil(store.patternSteps({ ...pat, bars: 1 }) / BAR());
    showMenuBelow(stepsBtn, [1, 2, 3, 4, 6, 8].map((bars) => ({
      label: `${bars * BAR()} steps (${bars} bar${bars > 1 ? 's' : ''})`,
      checked: pat.bars === bars,
      disabled: bars < min,
      action: () => {
        if (pat.bars === bars) return; // re-picking the current length shouldn't pollute the undo history
        store.checkpoint(); pat.bars = bars; store.emit('notes'); store.emit('patterns');
      },
    })));
  });
  const swingKnob = createKnob({
    value: store.project.swing, min: 0, max: 1, def: 0, size: 18, label: 'Swing', fmt: (v) => (v ? `${Math.round(v * 100)}%` : 'Off'),
    onStart: () => store.checkpoint(), onChange: (v) => { store.project.swing = v; },
  });
  swingKnob.addEventListener('pointerdown', (e) => e.stopPropagation(), true);
  for (const evt of ['project', 'settings']) store.on(evt, () => swingKnob.setValue(store.project.swing));
  win.titleExtra.append(h('span', { class: 'tb-flex' }), h('span', { class: 'cr-steps-lbl' }, 'Swing'), swingKnob, h('span', { class: 'cr-steps-lbl' }, 'Steps'), stepsBtn);

  const ledsEl = h('div', { class: 'cr-leds' });
  const group = h('button', { class: 'cr-selection', 'data-hint': 'Select, copy, move and route channels', 'aria-haspopup': 'menu' }, 'Channel');
  const header = h('div', { class: 'cr-header' }, h('div', { class: 'cr-left cr-left-head' }, ['Pan', 'Vol', 'FX'].map((text) => h('span', {}, text)), group), ledsEl);
  const rowsEl = h('div', {
    class: 'cr-rows', tabIndex: 0, role: 'grid', 'aria-label': 'Channel rack steps',
  });
  const addBtn = h('button', { class: 'cr-add', 'data-hint': 'Add channel' }, icon('plus'), 'Add channel');
  addBtn.addEventListener('click', () => showMenuBelow(addBtn, actions.channelMenuItems()));
  const footer = h('div', { class: 'cr-footer' });
  const scroll = h('div', { class: 'cr-scroll' }, header, rowsEl, footer);
  win.body.append(scroll, instructions(rowsEl,
    'Use the arrow keys to move, Shift and up or down to select rows, Space to toggle a step, Enter to edit notes and Escape to return to playback shortcuts.'));
  overlayScrollbars(scroll, { host: win.body });
  app.follow.watch(win.body, '.cr-pads, .cr-leds, .cr-graph');
  win.body.classList.add('cr-body');
  scroll.style.setProperty('--pad-width', `${PAD_WIDTH}px`);
  scroll.style.setProperty('--pad-gap', `${PAD_GAP}px`);
  scroll.style.setProperty('--beat-gap', `${BEAT_GAP}px`);
  let viewport = { first: 0, end: 0, group: 4, count: 0 };
  const views = { auto: 'Automatic', steps: 'Step buttons', preview: 'Piano roll previews' };
  let view = 'auto', channelViews = new WeakMap(), remember = false;
  try {
    const saved = localStorage.getItem('openstudio.rackView');
    if (Object.hasOwn(views, saved)) view = saved;
  } catch { /* temporary session */ }
  try { remember = localStorage.getItem('openstudio.rememberSteps') === 'true'; } catch { /* temporary session */ }
  const options = h('button', { class: 'cr-options', 'data-hint': 'Step sequencer options' }, 'View', h('span', { class: 'caret' }, '▼'));
  options.addEventListener('click', () => showMenuBelow(options, [
    { title: 'Channel display' },
    ...Object.entries(views).map(([key, label]) => ({ label, checked: view === key, action: () => {
      view = key;
      channelViews = new WeakMap();
      try { localStorage.setItem('openstudio.rackView', key); } catch { /* temporary session */ }
      renderPads();
    } })),
    { separator: true },
    { label: 'Mute removed steps', checked: remember, action: () => {
      remember = !remember;
      try { localStorage.setItem('openstudio.rememberSteps', String(remember)); } catch { /* temporary session */ }
    } },
  ]));
  win.titleExtra.prepend(options);
  const graph = installStepGraph(store, win, scroll, footer, () => viewport);
  win.titleExtra.prepend(addBtn);

  // ------------------------------------------------------------- row build
  const rowMap = new Map();
  const selection = rackSelection(app, rowMap, scroll, group, () => cursor.reveal());
  let lastSel = null; // currently marked row, so selection changes touch one row pair
  let lastLed = -1; // playhead step currently lit in the header

  function openRoll(ch, step, y) {
    const data = rowMap.get(ch.id)?.data;
    if (!data) return;
    store.selectChannel(ch.id);
    wm.get('piano').show();
    app.emit('pianoJump', previewTarget(data, step, y));
  }

  function channelMenu(ch) {
    return [
      { label: 'Piano roll', shortcut: 'F7', action: () => openRoll(ch) },
      { label: 'Row display', submenu: [
        { label: 'Follow rack view', checked: !channelViews.has(ch), action: () => { channelViews.delete(ch); renderPads(); } },
        ...['steps', 'preview'].map((key) => ({ label: views[key], checked: channelViews.get(ch) === key, action: () => {
          channelViews.set(ch, key);
          renderPads();
        } })),
      ] },
      { label: 'Channel settings…', shortcut: 'F10', action: () => actions.openChannelSettings(ch.id) },
      { separator: true },
      { label: 'Rename…', shortcut: 'F2', action: () => actions.renameChannel(ch.id) },
      { label: 'Color', submenu: COLORS.map((c) => ({ label: ' ', swatch: c, checked: ch.color === c, action: () => { store.checkpoint(); ch.color = c; store.emit('channels'); } })) },
      { label: 'Selected rows', submenu: selection.commands },
      { label: selection.list(ch).length > 1 ? 'Route selected rows to mixer' : 'Route to mixer', submenu: () => mixerRouteItems(ch) },
      { label: 'Route to free mixer inserts', shortcut: 'Ctrl+L', action: () => selection.route('free', null, ch) },
      { separator: true },
      { label: 'Fill each 2 steps', action: () => fill(ch, 2) },
      { label: 'Fill each 4 steps', action: () => fill(ch, 4) },
      { label: 'Fill each 8 steps', action: () => fill(ch, 8) },
      { label: 'Shift steps left', action: () => shiftSteps(ch, -1) },
      { label: 'Shift steps right', action: () => shiftSteps(ch, 1) },
      { separator: true },
      { label: 'Mute', checked: ch.mute, action: () => { store.checkpoint(); ch.mute = !ch.mute; store.emit('channels'); } },
      { label: 'Solo', checked: ch.solo, action: () => { store.checkpoint(); ch.solo = !ch.solo; store.emit('channels'); } },
      { separator: true },
      { label: 'Clone', action: () => store.cloneChannel(ch.id) },
      { label: 'Clear notes (this pattern)', action: () => { store.checkpoint(); delete store.currentPattern.notes[ch.id]; store.emit('notes'); } },
      { label: 'Delete', action: () => store.removeChannel(ch.id) },
    ];
  }

  function mixerRouteItems(ch) {
    // Master plus every insert, tiled into submenus so any track is directly reachable
    const common = selection.list(ch).every((id) => store.channel(id)?.mixer === ch.mixer);
    return routeMenuItems(store.project.mixer.map((m) => m.name), common ? ch.mixer : -1, (i) => selection.route('together', i, ch));
  }

  /** FL's "Fill each N steps": replace the channel's steps in this pattern with one hit every N steps. */
  function fill(ch, every) {
    const pat = store.currentPattern;
    const n = store.patternSteps(pat);
    if (Math.ceil(n / every) > MAX_EDIT_NOTES) return messageDialog('Could not fill pattern', 'This would create over a million notes. Choose a shorter pattern.');
    store.checkpoint();
    const pitch = ch.rootPitch ?? 60;
    pat.notes[ch.id] = [];
    for (let s0 = 0; s0 < n; s0 += every) pat.notes[ch.id].push({ p: pitch, s: s0, l: 1, v: 0.78 });
    store.emit('notes');
  }

  /** Rotate the channel's notes by one step, wrapping around the pattern. */
  function shiftSteps(ch, dir) {
    const pat = store.currentPattern;
    const list = pat.notes[ch.id];
    if (!list?.length) return;
    store.checkpoint();
    const n = store.patternSteps(pat);
    for (const note of list) note.s = (((note.s + dir) % n) + n) % n;
    store.emit('notes');
  }

  // FL-style rack shortcuts while the rack has focus
  scroll.tabIndex = -1;
  const cursor = installRackCursor({
    grid: rowsEl, scroll, header, store, rows: rowMap, viewport: () => viewport,
    resizeGrid, toggleStep, openRoll,
  });
  scroll.addEventListener('keydown', (e) => {
    const ch = store.selectedChannel;
    if (!ch) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (selection.shortcut(e)) {
      e.preventDefault(); e.stopPropagation();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault(); e.stopPropagation();
      selection.move(e.key === 'ArrowUp' ? -1 : 1);
    } else if (!e.altKey && !ctrl && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault(); e.stopPropagation();
      const list = store.project.channels;
      const i = list.indexOf(ch) + (e.key === 'ArrowUp' ? -1 : 1);
      if (list[i]) { selection.choose(list[i].id, e); cursor.reveal(); }
    } else if (e.key === 'Delete' && e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      store.removeChannel(ch.id);
    }
  });
  rowsEl.addEventListener('pointerdown', () => scroll.focus({ preventScroll: true }), true);

  // drop samples (browser sample folders, the project's samples, or files from the desktop): onto a sampler row it
  // replaces that channel's sample, anywhere else it makes a new sampler channel
  const sound = 'text/openstudio-sound';
  let highlighted;
  const highlight = (el) => {
    if (highlighted === el) return;
    highlighted?.classList.remove('cr-drop');
    highlighted = el;
    el?.classList.add('cr-drop');
  };
  scroll.addEventListener('dragover', (e) => {
    const preset = e.dataTransfer.types.includes(sound);
    if (!preset && !acceptsAudio(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    highlight(preset && e.shiftKey ? e.target.closest?.('.cr-row') : null);
  });
  scroll.addEventListener('dragleave', (e) => { if (!scroll.contains(e.relatedTarget)) highlight(null); });
  window.addEventListener('dragend', () => highlight(null));
  scroll.addEventListener('drop', async (e) => {
    highlight(null);
    const target = store.channel(Number(e.target.closest?.('.cr-row')?.dataset.ch));
    if (e.dataTransfer.types.includes(sound)) {
      e.preventDefault();
      app.browser.dropSound(e.dataTransfer.getData(sound), target, e.shiftKey);
      return;
    }
    if (!acceptsAudio(e.dataTransfer)) return;
    const samples = droppedAudio(e.dataTransfer, app.browser);
    if (!samples.length) return;
    e.preventDefault();
    if (target?.type === 'pads') {
      const loaded = await actions.loadPads(target, 0, 'empty', samples);
      if (loaded.length) {
        store.selectChannel(target.id);
        actions.openChannelSettings(target.id);
        app.emit('selectPad', { id: target.id, index: loaded[0] });
      }
    } else await actions.addSamplerFromFile(samples, target);
  });

  function buildRow(ch) {
    const led = h('button', { class: `led cr-led${ch.mute ? '' : ' on'}`, 'data-hint': 'Channel enabled — click to mute, right-click to solo' });
    led.classList.toggle('solo', !!ch.solo);
    led.setAttribute('aria-pressed', String(!ch.mute));
    const solo = () => { store.checkpoint(); ch.solo = !ch.solo; store.emit('channels'); };
    led.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return solo();
      store.checkpoint(); ch.mute = !ch.mute; store.emit('channels');
    });
    led.addEventListener('contextmenu', (e) => { e.preventDefault(); solo(); });

    const pan = createKnob({
      value: ch.pan, min: -1, max: 1, def: 0, size: 24, bipolar: true, label: 'Panning',
      fmt: (v) => (Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`),
      onStart: () => store.checkpoint(),
      target: { kind: 'channel', id: ch.id, param: 'pan' },
      onChange: (v) => { ch.pan = v; store.emit('channelMix'); },
    });
    const vol = createKnob({
      value: ch.vol, min: 0, max: 1, def: 0.78, size: 24, label: 'Channel volume',
      fmt: (v) => `${Math.round((v / 0.78) * 100)}%`,
      onStart: () => store.checkpoint(),
      target: { kind: 'channel', id: ch.id, param: 'vol' },
      onChange: (v) => { ch.vol = v; store.emit('channelMix'); },
    });

    const mix = h('button', { class: 'cr-mix', 'data-hint': 'Mixer track — click to route, scroll to change' }, ch.mixer === 0 ? '—' : String(ch.mixer));
    mix.setAttribute('aria-haspopup', 'dialog');
    mix.addEventListener('click', () => {
      const ids = selection.list(ch);
      const common = ids.every((id) => store.channel(id)?.mixer === ch.mixer);
      const label = ids.length === 1 ? ch.name : ids.length + ' channels';
      pickTrack(store, 'Route ' + label, { current: common ? ch.mixer : -1 }, (i) => selection.route('together', i, ch));
    });
    mix.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showMenu(mixerRouteItems(ch), e.clientX, e.clientY);
    });
    // one undo entry per wheel gesture, like the knobs
    let lastWheelRoute = -Infinity;
    mix.addEventListener('wheel', (e) => {
      e.preventDefault();
      const next = clamp(ch.mixer - Math.sign(e.deltaY), 0, MIXER_TRACKS - 1);
      if (next === ch.mixer) return;
      const now = performance.now();
      if (now - lastWheelRoute > 600) store.checkpoint();
      lastWheelRoute = now;
      ch.mixer = next;
      store.emit('channels'); store.emit('mixer');
    }, { passive: false });

    const nameIco = h('span', { class: 'cr-name-ico', style: { color: ch.color } }, icon(channelIcon(ch)));
    const nameTxt = h('span', { class: 'cr-name-txt' }, ch.name);
    const name = h('button', { class: 'cr-name', 'data-hint': 'Ctrl-click to add · Shift-click for a range · double-click for settings · right-click for options' },
      nameIco, nameTxt);
    name.addEventListener('click', (e) => {
      selection.choose(ch.id, e);
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey) engine.preview(ch, ch.rootPitch ?? 60);
    });
    name.addEventListener('dblclick', (e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) actions.openChannelSettings(ch.id); });
    name.addEventListener('contextmenu', (e) => { e.preventDefault(); selection.focus(ch.id); showMenu(channelMenu(ch), e.clientX, e.clientY); });
    name.addEventListener('wheel', (e) => {
      if (!e.shiftKey || !(e.deltaY || e.deltaX)) return;
      e.preventDefault(); e.stopPropagation();
      selection.focus(ch.id);
      selection.move(Math.sign(e.deltaY || e.deltaX));
    }, { passive: false });
    const selector = selection.selector(ch.id);

    const edit = h('button', { class: 'cr-edit', 'data-hint': 'Open piano roll · F7' }, icon('pianoroll'));
    edit.addEventListener('click', () => openRoll(ch));
    // The name and selector operate on the same row. Keep a single tab
    // stop for both. The header menu can toggle arbitrary rows by keyboard.
    selector.tabIndex = -1;
    const controls = [led, pan, vol, mix, name, edit];
    for (const el of controls) el.tabIndex = -1;
    const left = h('div', { class: 'cr-left', role: 'rowheader' }, led, pan, vol, mix, name, selector, edit);
    const pads = h('div', { class: 'cr-pads', role: 'presentation' });
    const preview = h('button', { class: 'cr-preview', role: 'gridcell', id: `rack-preview-${ch.id}`, tabIndex: -1, 'aria-colindex': 2, 'data-hint': 'Open the piano roll at this position' }, h('canvas'));
    const jump = (e) => {
      e.preventDefault();
      if (e.type === 'click' && e.detail === 0) return openRoll(ch); // keyboard
      const rect = preview.getBoundingClientRect();
      const step = previewGrid(viewport, rect.width).stepAt(e.clientX - rect.left);
      openRoll(ch, step, (e.clientY - rect.top) / rect.height);
    };
    preview.addEventListener('click', jump);
    preview.addEventListener('contextmenu', jump);
    const row = h('div', { class: 'cr-row', role: 'row', dataset: { ch: ch.id } }, left, pads);
    row.style.setProperty('--ch-color', ch.color);
    return { row, pads, controls, selector, preview, edit, name, nameTxt, nameIco, led, pan, vol, mix, ch, iconType: channelIcon(ch) };
  }

  /** Update the existing rows in place for changes that keep the channel list itself unchanged. */
  function refreshRows() {
    for (const ch of store.project.channels) {
      const r = rowMap.get(ch.id);
      if (!r) { rebuild(); return; } // safety net: never let the rows desync from the channels
      r.led.classList.toggle('on', !ch.mute);
      r.led.classList.toggle('solo', !!ch.solo);
      r.led.setAttribute('aria-pressed', String(!ch.mute));
      const mixTxt = ch.mixer === 0 ? '—' : String(ch.mixer);
      if (r.mix.textContent !== mixTxt) r.mix.textContent = mixTxt;
      if (r.nameTxt.textContent !== ch.name) r.nameTxt.textContent = ch.name;
      if (r.iconType !== channelIcon(ch)) { r.iconType = channelIcon(ch); r.nameIco.replaceChildren(icon(channelIcon(ch))); }
      if (r.row.style.getPropertyValue('--ch-color') !== ch.color) { r.nameIco.style.color = ch.color; r.row.style.setProperty('--ch-color', ch.color); }
      if (r.vol.value !== ch.vol) r.vol.setValue(ch.vol);
      if (r.pan.value !== ch.pan) r.pan.setValue(ch.pan);
    }
  }

  let pendingPreview = false;
  function refreshPreviews() {
    if (pendingPreview) return;
    pendingPreview = true;
    requestAnimationFrame(() => {
      pendingPreview = false;
      if (!win.visible) return;
      for (const row of rowMap.values()) {
        if (!row.preview.hidden) drawRackPreview(row, viewport, BAR());
      }
    });
  }
  appearance.on('change', refreshPreviews);
  win.on('show', refreshPreviews);

  function rebuild() {
    rowsEl.replaceChildren();
    rowMap.clear();
    rowsEl.setAttribute('aria-rowcount', store.project.channels.length);
    for (const ch of store.project.channels) {
      const r = buildRow(ch);
      r.row.setAttribute('aria-rowindex', rowMap.size + 1);
      r.padKey = null;
      r.padStates = null;
      rowMap.set(ch.id, r);
      rowsEl.append(r.row);
    }
    lastSel = null;
    refreshPads();
    refreshSelection();
  }

  // ------------------------------------------------------------------ pads
  /** Pads are shaded in groups: a beat in x/4, a dotted beat (3 eighths) in 6/8, 9/8, 12/8, two eighths otherwise. */
  function padGroup() {
    const beat = BEAT();
    if (beat >= 4) return beat;
    return store.project.timeSig[0] % 3 === 0 ? beat * 3 : beat * 2;
  }

  function renderPads() {
    const { first, end, group, count } = viewport;
    const key = `${first}:${end}:${group}`;
    if (ledsEl.dataset.key !== key) {
      ledsEl.dataset.key = key;
      const leds = document.createDocumentFragment();
      for (let i = first; i < end; i++) {
        const label = count < 1000 || i % group === 0 ? i + 1 : '·';
        leds.append(h('div', { class: `cr-pled${i % group === 0 && i ? ' gap' : ''}`, dataset: { label } }));
      }
      ledsEl.replaceChildren(leds);
      lastLed = -1;
    }
    if (scroll.dataset.range !== `${key}:${count}`) {
      scroll.dataset.range = `${key}:${count}`;
      rowsEl.setAttribute('aria-colcount', count + 1);
      scroll.classList.toggle('short', count <= 32);
      scroll.classList.toggle('windowed', first !== 0 || end !== count);
      scroll.style.setProperty('--steps-width', `${rackOffset(count, group) - PAD_GAP + 12}px`);
      scroll.style.setProperty('--pads-before', `${rackOffset(first, group)}px`);
      scroll.style.setProperty('--pads-after', `${rackOffset(count, group) - rackOffset(end, group)}px`);
    }
    for (const row of rowMap.values()) {
      if (row.padKey !== key) {
        const pads = document.createDocumentFragment();
        for (let i = first; i < end; i++) {
          const cls = `cr-pad g${Math.floor(i / group) % 2}${i % group === 0 && i ? ' gap' : ''}`;
          pads.append(h('div', {
            class: cls, dataset: { step: i }, role: 'gridcell', id: `rack-${row.ch.id}-${i}`, 'aria-colindex': i + 2,
            'aria-label': `Step ${i + 1}, off`, 'aria-selected': 'false',
          }));
        }
        row.pads.replaceChildren(pads, row.preview);
        row.padKey = key;
        row.padStates = new Uint8Array(end - first);
      }
      const mode = channelViews.get(row.ch) ?? view;
      const preview = mode === 'preview' || (mode === 'auto' && row.data.melodic);
      row.preview.hidden = !preview;
      row.preview.setAttribute('aria-colspan', count);
      row.led.setAttribute('aria-label', `${row.ch.name} enabled${row.ch.solo ? ', solo' : ''}`);
      row.mix.setAttribute('aria-label', `Route ${row.ch.name}, ${row.ch.mixer ? 'insert ' + row.ch.mixer : 'master'}`);
      row.pan.setAttribute('aria-label', `${row.ch.name} pan`);
      row.vol.setAttribute('aria-label', `${row.ch.name} volume`);
      row.pads.classList.toggle('show-preview', preview);
      row.preview.setAttribute('aria-label', `${row.ch.name}, ${row.data.notes.length} notes, open piano roll`);
      row.selector.setAttribute('aria-label', 'Select ' + row.ch.name);
      row.edit.setAttribute('aria-label', `Open ${row.ch.name} in piano roll`);
      for (let i = first; i < end; i++) {
        const velocity = row.data.hits.get(i) ?? 0;
        const local = i - first;
        if (row.padStates[local] === velocity) continue;
        row.padStates[local] = velocity;
        const pad = row.pads.children[local];
        const state = velocity > 1 ? `velocity ${velocity - 1}%` : velocity ? 'muted' : 'off';
        pad.setAttribute('aria-label', `Step ${i + 1}, ${state}`);
        pad.setAttribute('aria-selected', String(velocity > 1));
        pad.classList.toggle('on', velocity > 1);
        pad.classList.toggle('muted', velocity === 1);
        if (velocity > 1) pad.style.setProperty('--velocity', `${velocity - 1}%`);
      }
    }
    refreshPreviews();
    cursor.refresh();
  }

  function resizeGrid() {
    const { count, group, first, end } = viewport;
    if (count <= 128) return;
    const range = rackRange(count, group, scroll.scrollLeft, scroll.clientWidth);
    if (first === range.first && end === range.end) return;
    viewport = { count, group, ...range };
    renderPads();
    graph.refresh();
  }
  scroll.addEventListener('scroll', resizeGrid);
  new ResizeObserver(() => { resizeGrid(); refreshPreviews(); }).observe(scroll);

  let shownPattern = null;
  function refreshPads() {
    const pat = store.currentPattern;
    shownPattern = pat;
    const count = store.patternSteps(pat), group = padGroup();
    if (count !== viewport.count || group !== viewport.group) {
      const range = count <= 128 ? { first: 0, end: count } : rackRange(count, group, scroll.scrollLeft, scroll.clientWidth);
      viewport = { count, group, ...range };
      stepsLabel.textContent = String(count);
    }
    for (const [id, row] of rowMap) {
      row.data = rackNotes(pat.notes[id] || [], row.ch.rootPitch);
    }
    renderPads();
    graph.refresh();
  }

  function refreshSelection() {
    selection.refresh();
    const sel = store.project.selected.channel;
    if (sel === lastSel) return;
    for (const id of [lastSel, sel]) {
      const r = rowMap.get(id);
      if (!r) continue;
      r.row.classList.toggle('selected', id === sel);
      for (const control of r.controls) control.tabIndex = id === sel ? 0 : -1;
    }
    cursor.refresh();
    lastSel = sel;
  }

  // paint behaviour
  let paint = null;
  const stopPaint = () => { paint = null; };
  function paintRange(gesture, to) {
    try {
      return store.paintSteps(store.currentPattern, gesture.chId, gesture.step, to, gesture.on, {
        remember,
        beforeChange: () => {
          if (!gesture.changed) store.checkpoint();
          gesture.changed = true;
        },
      });
    } catch (err) {
      stopPaint();
      messageDialog('Could not paint steps', err.message);
      return false;
    }
  }

  function toggleStep(chId, step, erase = false) {
    const notes = store.currentPattern.notes[chId] || [];
    const on = !erase && !notes.some((note) => noteStep(note) === step && !note.m);
    const gesture = { chId, step, on, changed: false };
    if (paintRange(gesture, step) && on) {
      const hit = store.currentPattern.notes[chId].find((note) => noteStep(note) === step && !note.m);
      if (hit) engine.preview(store.channel(chId), hit.p, hit.v, 0.25);
    }
    return gesture;
  }

  rowsEl.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('.cr-pad');
    if (!pad || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    const chId = Number(pad.closest('.cr-row').dataset.ch);
    const step = Number(pad.dataset.step);
    selection.choose(chId);
    cursor.setStep(step);
    paint = { ...toggleStep(chId, step, e.button === 2), id: e.pointerId };
  });
  // Paint by pointer position instead of pointerover: fast drags can skip pads otherwise.
  window.addEventListener('pointermove', (e) => {
    if (!paint || e.pointerId !== paint.id) return;
    if (e.buttons === 0) { stopPaint(); return; }
    const pad = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cr-pad');
    if (!pad || Number(pad.closest('.cr-row').dataset.ch) !== paint.chId) return;
    const step = Number(pad.dataset.step);
    if (paint.step === step) return;
    paintRange(paint, step);
    if (paint) { paint.step = step; cursor.setStep(step); }
  });
  // the gesture always ends: pointerup, cancelled drags, or losing the window mid-drag
  window.addEventListener('pointerup', stopPaint);
  window.addEventListener('pointercancel', stopPaint);
  window.addEventListener('blur', stopPaint);
  rowsEl.addEventListener('contextmenu', (e) => { if (e.target.closest('.cr-pad')) e.preventDefault(); });

  // ------------------------------------------------------------- bindings
  store.on('project', () => { stopPaint(); rebuild(); });
  // volume / pan changed elsewhere (a MIDI controller, an agent, automation editing)
  store.on('channelMix', () => {
    for (const ch of store.project.channels) {
      const r = rowMap.get(ch.id);
      if (r) {
        if (r.vol.value !== ch.vol) r.vol.setValue(ch.vol);
        if (r.pan.value !== ch.pan) r.pan.setValue(ch.pan);
      }
    }
  });
  store.on('channels', () => {
    if (paint && !store.channel(paint.chId)) stopPaint();
    // Row handlers close over the channel object. A replacement with the same id must rebind them.
    const channels = store.project.channels;
    if (channels.length === rowMap.size && channels.every((ch, i) =>
      rowMap.get(ch.id)?.ch === ch && rowsEl.children[i] === rowMap.get(ch.id).row)) {
      refreshRows();
      refreshPads();
      return;
    }
    // rebuild preserving scroll
    const top = scroll.scrollTop;
    rebuild();
    scroll.scrollTop = top;
  });
  store.on('notes', refreshPads);
  store.on('patterns', refreshPads);
  store.on('selection', () => {
    if (paint && paint.chId !== store.selectedChannel?.id) stopPaint();
    if (shownPattern !== store.currentPattern) { stopPaint(); refreshPads(); }
    refreshSelection();
  });
  rebuild();

  function update() {
    if (!win.visible) return;
    let cur = -1;
    if (transport.playing) {
      const { pos, ghost } = transport.patternPlayhead(viewport.count);
      if (!ghost) {
        cur = Math.floor(pos);
        if (app.follow.active() && scroll.scrollWidth > scroll.clientWidth && !rowsEl.contains(document.activeElement)) {
          const { count, group } = viewport;
          const grid = previewGrid({ first: 0, end: count, group }, ledsEl.offsetWidth - 12);
          app.follow.move(scroll, grid.x(pos), scroll.clientWidth - header.firstChild.offsetWidth);
        }
      }
    }
    if (cur >= 0) cur = cur >= viewport.first && cur < viewport.end ? cur - viewport.first : -1;
    if (cur === lastLed) return; // nothing to move
    const leds = ledsEl.children;
    if (lastLed >= 0 && leds[lastLed]) leds[lastLed].classList.remove('on');
    if (cur >= 0 && leds[cur]) leds[cur].classList.add('on');
    lastLed = cur;
  }

  return { win, update, selection, revealSelection() { win.show(); cursor.reveal(); } };
}
