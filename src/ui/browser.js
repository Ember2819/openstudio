import { h, clamp } from '../util.js';
import { automationName, describeTarget } from '../automation.js';
import { icon } from './icons.js';
import { ENGINES, DRUM_KIT, defaultParams } from '../audio/instruments.js';
import { newSlot } from '../mixerroutes.js';
import { effectPresetsFor } from '../effectpresets.js';
import { deleteEffectPreset } from './effectpresets.js';
import { EFFECT_DEFS, EFFECT_GROUPS } from '../audio/effects.js';
import { showMenu } from './menu.js';
import { messageDialog } from './dialog.js';
import { soundQuery } from '../soundquery.js';
import { browserTree } from './browsertree.js';
import { deletePreset, loadPreset } from './presetpicker.js';
import { showToast } from './toast.js';
import { browserPlayer } from './browserplayer.js';
import { browserFiles } from './browserfiles.js';
import { filterBrowser } from './browserfilter.js';

const channelIcon = (c) => ({ pads: 'drum', drum: 'drum', sampler: 'sampler', organ: 'keys', pluck: 'wave', sfx: 'wave', sf: c.bank === 128 ? 'drum' : 'piano' }[c.type] || 'synth');

export function createBrowser(app) {
  const { store, engine, wm, actions } = app;
  const root = document.getElementById('browser');
  const splitter = document.getElementById('browser-splitter');

  const search = h('input', {
    type: 'search', placeholder: 'Search Browser', 'aria-label': 'Search Browser', class: 'br-search',
    'data-hint': 'Search names and folders · Use quotes, *, OR or -exclude · F3 for next result',
  });
  const tree = h('div', { class: 'br-tree', role: 'tree', 'aria-label': 'Browser', tabIndex: 0 });
  const status = h('div', { class: 'br-status', role: 'status' });
  const open = new Set(['Current project', 'Instruments', 'Sample folders']);
  const collapsed = new Set(); // independent disclosure during a search
  const starKey = 'openstudio.browser.stars';
  let stars = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(starKey));
    if (Array.isArray(saved)) stars = new Set(saved.filter((s) => typeof s === 'string'));
  } catch { /* storage unavailable */ }
  const files = browserFiles(app, render, (node) => player.sampleNode(node), () => player.clear());
  const player = browserPlayer(app, files, tree, (path) => list.playing(path));
  let tab = 'All';
  let searching = false;
  const tabs = ['All', 'Project', ...(files.library ? ['Files'] : []), 'Starred'].map((name) => h('button', {
    class: 'br-tab', 'aria-label': name, 'aria-pressed': String(name === tab),
    onClick: () => {
      if (tab === name) return;
      player.stop();
      tab = name;
      tabs.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-label') === name)));
      reset();
    },
  }, name === 'Starred' ? icon('star') : null, h('span', {}, name)));
  const collapse = h('button', { class: 'win-btn', 'data-hint': 'Collapse all folders', onClick: () => {
    player.stop();
    if (searching) for (const path of list.folders()) collapsed.add(path);
    else open.clear();
    render(true);
  } }, icon('collapse'));
  const refresh = files.library && h('button', { class: 'win-btn', 'data-hint': 'Refresh sample folders', onClick: files.refresh }, icon('refresh'));
  const header = h('div', { class: 'br-header' }, icon('browser'), h('span', { class: 'br-title' }, 'Browser'), refresh, collapse, player.options);
  root.append(header, h('div', { class: 'br-query' }, icon('search'), search), h('div', { class: 'br-tabs' }, tabs), status, tree, player.el);

  const spec = (type, extra) => ({ type, params: defaultParams(type), ...extra });
  function generatorNode(p) {
    const info = ENGINES[p.type];
    const add = () => actions.addChannel(p.type, p);
    return {
      label: p.name, icon: info.icon, preset: p,
      hint: 'Drag to add a channel · Shift-drop on a ' + info.label + ' channel to replace its sound',
      onClick: () => engine.previewSpec({ type: p.type, params: { ...p.params } }, /bass/i.test(p.category) ? 48 : 60),
      onDbl: add,
      onContext: (e) => {
        const target = store.selectedChannel;
        showMenu([
          { label: 'Add as new channel', action: add },
          ...(target?.type === p.type ? [{ label: 'Load in ' + target.name, action: () => loadPreset(app, target, p) }] : []),
          ...(p.user ? [{ separator: true }, { label: 'Delete saved preset…', action: () => deletePreset(app, p) }] : []),
        ], e.clientX, e.clientY);
      },
    };
  }

  function effectFolders(saved) {
    const folders = [];
    for (const [type, def] of Object.entries(EFFECT_DEFS)) {
      const mine = [], builtin = [];
      for (const preset of effectPresetsFor(app, type)) {
        const add = () => addEffect(type, preset);
        (preset.user ? mine : builtin).push({
          label: preset.name, icon: 'fx', dragEffect: type, dragEffectPreset: preset.name,
          hint: 'Double-click to add ' + def.name + ' · Drop on an empty slot or an existing ' + def.name,
          onDbl: add,
          onContext: (e) => showMenu([
            { label: 'Add ' + def.name + ' to selected insert', action: add },
            ...(preset.user ? [{ separator: true }, { label: 'Delete saved preset…', action: () => deleteEffectPreset(app, preset) }] : []),
          ], e.clientX, e.clientY),
        });
      }
      if (mine.length) saved.push({ label: def.name, icon: 'fx', children: mine });
      if (builtin.length) folders.push({ label: def.name, icon: 'fx', children: builtin });
    }
    return folders;
  }

  function generatorFolders() {
    const saved = [], factory = [];
    for (const [type, info] of Object.entries(ENGINES)) {
      const mine = [], groups = new Map();
      for (const p of app.presets.entries) {
        if (p.type !== type) continue;
        if (p.user) { mine.push(generatorNode(p)); continue; }
        if (!groups.has(p.category)) groups.set(p.category, []);
        groups.get(p.category).push(generatorNode(p));
      }
      if (mine.length) saved.push({ label: info.label, icon: info.icon, children: mine });
      factory.push({
        label: info.label + ' presets', icon: 'folder',
        children: [...groups].map(([label, children]) => ({ label, icon: 'folder', children })),
      });
    }
    return { saved, factory };
  }

  function soundfontNodes() {
    const cat = actions.catalog();
    if (!cat) return [{ label: 'Loading instruments…', icon: 'wave', children: [] }];
    const sfSpec = (extra) => ({ type: 'sf', params: defaultParams('sf'), ...extra });
    return [
      {
        label: 'Instruments', icon: 'piano',
        children: cat.families.map((f) => ({
          label: f.name, icon: 'folder',
          children: f.presets.map((p) => ({
            label: p.name, icon: 'piano', hint: 'Click to preview · double-click to add a channel',
            onClick: () => engine.previewSpec(sfSpec({ bank: p.bank, program: p.program }), 60),
            onDbl: () => actions.addInstrument({ name: p.name, bank: p.bank, program: p.program }),
          })),
        })),
      },
      {
        label: 'Drum kits', icon: 'drum',
        children: cat.kits.map((k) => ({
          label: k.name, icon: 'folder',
          children: [
            { label: 'Full kit (piano roll)', icon: 'drum', onClick: () => engine.previewSpec(sfSpec({ bank: 128, program: k.program }), 36), onDbl: () => actions.addInstrument({ name: k.name, bank: 128, program: k.program, rootPitch: 36 }) },
            ...k.pieces.filter((pc) => pc.key >= 27).map((pc) => ({
              label: pc.name, icon: 'drum',
              onClick: () => engine.previewSpec(sfSpec({ bank: 128, program: k.program, fixedKey: pc.key }), 60),
              onDbl: () => actions.addInstrument({ name: pc.name, bank: 128, program: k.program, fixedKey: pc.key }),
            })),
          ],
        })),
      },
    ];
  }

  function projectNodes() {
    const proj = store.project;
    const routed = store.usedMixerTracks();
    return [
      {
        label: 'Current project', icon: 'file',
        children: [
          {
            label: 'Channels', icon: 'channelrack',
            children: proj.channels.map((c) => ({
              label: c.name, path: 'channel-' + c.id, icon: channelIcon(c), color: c.color,
              onClick: () => { store.selectChannel(c.id); return engine.preview(c, c.rootPitch ?? 60); },
              onDbl: () => wm.get('piano').show(),
            })),
          },
          {
            label: 'Patterns', icon: 'pattern',
            children: proj.patterns.map((p) => ({
              label: p.name, path: 'pattern-' + p.id, icon: 'pattern', color: p.color, dragPattern: p.id,
              onClick: () => store.selectPattern(p.id),
              onDbl: () => wm.get('rack').show(),
            })),
          },
          ...(proj.automations.length ? [{
            label: 'Automation', icon: 'fx',
            children: proj.automations.map((a) => ({
              label: automationName(store, a), path: 'automation-' + a.id, icon: 'fx', color: a.color, dragAutomation: a.id,
              hint: describeTarget(store, a.target) + ' · Double-click to edit · Drag to the playlist',
              onDbl: () => actions.openAutomation(a.id),
              onContext: (e) => showMenu([
                { label: 'Edit automation…', action: () => actions.openAutomation(a.id) },
                { label: 'Place at playhead', action: () => actions.placeAutomation(a.id) },
                { label: 'Rename…', action: () => actions.renameAutomation(a.id) },
                { separator: true },
                { label: 'Delete automation…', action: () => actions.removeAutomation(a.id) },
              ], e.clientX, e.clientY),
            })),
          }] : []),
          {
            label: 'Mixer', icon: 'mixer',
            children: [...routed].sort((a, b) => a - b).map((i) => ({ m: proj.mixer[i], i }))
              .map(({ m, i }) => ({
                label: !i || m.name === 'Insert ' + i ? m.name : i + ' · ' + m.name,
                path: 'mixer-' + i, icon: 'mixer', color: m.color,
                hint: 'Select mixer track · Double-click to open the mixer',
                onClick: () => { proj.selected.mixer = i; store.emit('mixerSelection'); },
                onDbl: () => wm.get('mixer').show(),
              })),
          },
        ],
      },
      {
        label: 'Samples', icon: 'wave',
        children: [
          { label: 'Import sample…', icon: 'plus', onClick: () => actions.importSamples() },
          ...[...store.samples.entries()].map(([id, s]) => player.sampleNode({
            label: s.name, path: 'sample-' + id, icon: 'wave', dragSample: id,
            hint: 'Click to preview · Alt-click to play through · Double-click to add a sampler',
          })),
        ],
      },
    ];
  }

  // Presets are immutable. Index them once per bank instead of rebuilding thousands of
  // callbacks on a channel selection, folder toggle, or keystroke.
  let sounds = null;
  const byFavorite = new Map();
  function soundNodes() {
    if (sounds) return sounds;
    const { saved, factory } = generatorFolders();
    const processors = effectFolders(saved);
    sounds = [
      ...(saved.length ? [{ label: 'My presets', icon: 'folder', children: saved }] : []),
      ...soundfontNodes(), ...factory,
      {
        label: 'Drum voices', icon: 'drum',
        children: DRUM_KIT.map((d) => ({
          label: d.name, icon: 'drum',
          onClick: () => engine.previewSpec({ type: 'drum', voice: d.voice, params: defaultParams('drum') }, 60),
          onDbl: () => actions.addChannel('drum', d),
        })),
      },
      {
        label: 'Generators', icon: 'synth',
        children: [
          ...Object.entries(ENGINES).map(([type, info]) => ({
            label: info.label, icon: info.icon, hint: info.blurb,
            onClick: () => engine.previewSpec(spec(type)), onDbl: () => actions.addChannel(type),
          })),
          { label: 'Drum pads', icon: 'drum', hint: 'Open the two-bank drum sampler', onDbl: () => actions.addPads(),
            onClick: () => engine.previewSpec({ type: 'drum', voice: 'kick', params: defaultParams('drum') }) },
          { label: 'Sampler…', icon: 'sampler', picker: true, onDbl: () => actions.addSamplerFromFile(), hint: 'Double-click to choose a sample' },
        ],
      },
      {
        label: 'Effects', icon: 'fx',
        children: Object.entries(EFFECT_GROUPS).map(([label, types]) => ({
          label, icon: 'folder',
          children: types.map((type) => ({
            label: EFFECT_DEFS[type].name, icon: 'fx',
            dragEffect: type, hint: 'Double-click to add to the selected track or drag to an empty mixer slot',
            onDbl: () => addEffect(type),
          })),
        })),
      },
      { label: 'Effect presets', icon: 'folder', children: processors },
    ];
    const index = (nodes, parent) => {
      for (const node of nodes) {
        const path = parent ? `${parent}/${node.label}` : node.label;
        if (node.children) index(node.children, path);
        else if (node.onDbl) {
          node.favorite = `sound:${path}`;
          if (!node.dragEffect && !node.picker) node.dragSound = node.favorite;
          byFavorite.set(node.favorite, node);
        }
      }
    };
    index(sounds, '');
    return sounds;
  }

  function nodes(filter) {
    const disk = files.library && (tab === 'All' || tab === 'Files');
    if (!disk || filter.empty) files.cancel();
    if (tab === 'Starred') {
      soundNodes();
      const saved = [];
      for (const key of stars) {
        const node = key.startsWith('file:') ? files.favorite(key.slice(5)) : byFavorite.get(key);
        if (node) saved.push(node);
      }
      return filterBrowser(saved, filter);
    }
    const folders = !disk ? [] : filter.empty ? files.folders() : files.search(filter);
    if (tab === 'Files') return folders;
    const [current, samples] = projectNodes();
    if (tab === 'Project') return filterBrowser([...current.children, samples], filter);
    return [
      ...filterBrowser([current], filter),
      ...(folders.length ? [{ label: 'Sample folders', icon: 'folder', children: folders }] : []),
      ...filterBrowser([samples, ...soundNodes()], filter),
    ];
  }

  function addEffect(type, preset) {
    if (preset?.user && !app.effectPresets.entries.includes(preset)) { showToast('This preset has changed. Select it again.'); return; }
    const track = store.project.selected.mixer;
    const slots = store.project.mixer[track].fx;
    const free = slots.findIndex((s) => !s);
    if (free < 0) { messageDialog('No free effect slots', 'Choose another mixer track or remove an effect to make room.'); return; }
    let slot;
    try { slot = newSlot(store, track, type); }
    catch (err) { messageDialog('Effect input', err.message); return; }
    if (preset) Object.assign(slot.params, preset.params);
    store.checkpoint();
    slots[free] = slot;
    engine.syncFx(track);
    store.emit('mixerSelection');
    wm.get('mixer').show();
    if (preset) actions.openEffect(track, free);
    store.emit('mixer');
  }

  const list = browserTree(tree, {
    expanded: (path) => searching ? !collapsed.has(path) : open.has(path),
    toggle(path, e) {
      if (!e.shiftKey) player.stop();
      const set = searching ? collapsed : open;
      if (set.has(path)) set.delete(path); else set.add(path);
      render();
    },
    load: files.load,
    starred: (node) => stars.has(node.favorite),
    star(node) {
      const key = node.favorite;
      if (stars.has(key)) stars.delete(key); else stars.add(key);
      try { localStorage.setItem(starKey, JSON.stringify([...stars])); } catch { /* session only */ }
      if (tab === 'Starred') render();
    },
    choose: player.choose,
    navigate: player.navigate,
    escape() {
      player.stop();
      if (search.value) clearSearch();
      else tree.blur();
    },
  });

  // A new route, renamed insert or deleted curve changes the tree.
  // Dragging clips and faders should leave existing rows mounted.
  const projectKey = () => JSON.stringify([
    store.project.automations.map((a) => [a.id, a.color, automationName(store, a), describeTarget(store, a.target)]),
    [...store.usedMixerTracks()].map((i) => [i, store.project.mixer[i].name, store.project.mixer[i].color]),
  ]);
  let outline, sampleCount;
  function render(resetView = false) {
    outline = projectKey();
    sampleCount = store.samples.size;
    const filter = soundQuery(search.value);
    searching = !filter.empty;
    const matches = nodes(filter);
    const info = (tab === 'All' || tab === 'Files') ? files.status() : '';
    const count = (items) => items.reduce((n, node) => n + (node.children ? count(node.children) : 1), 0);
    const n = searching ? count(matches) : 0;
    status.hidden = !searching && !info;
    status.textContent = [searching && (n.toLocaleString() + (n === 1 ? ' match' : ' matches')), info || (n > 1 && 'F3 · Next')].filter(Boolean).join('   ');
    list.set(matches, info || (searching ? 'No matches' : 'Star a sound, sample or effect to find it here.'), resetView);
  }

  function focusSearch() {
    if (!app.browserVisible()) actions.toggleBrowser();
    search.focus();
    search.select();
  }
  function reset() { collapsed.clear(); render(true); }
  function clearSearch() { search.value = ''; reset(); search.focus(); }
  search.addEventListener('input', reset);
  search.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      player.stop();
      if (search.value) clearSearch();
      else search.blur();
    } else if (['ArrowDown', 'Enter', 'F3'].includes(e.key)) {
      e.preventDefault();
      list.match(e.shiftKey && e.key === 'F3' ? -1 : 1, e.key !== 'F3');
      tree.focus({ preventScroll: true });
    }
  });
  const showProject = () => tab === 'All' || tab === 'Project';
  for (const evt of ['project', 'channels', 'patterns']) store.on(evt, () => { if (showProject()) render(); });
  store.on('sampleReady', () => { if (showProject() && sampleCount !== store.samples.size) render(); });
  for (const evt of ['playlist', 'mixer', 'pads']) store.on(evt, () => { if (showProject() && outline !== projectKey()) render(); });
  function rebuildSounds() {
    sounds = null;
    byFavorite.clear();
    if (tab === 'All' || tab === 'Starred') render();
  }
  store.on('soundfontReady', rebuildSounds);
  app.presets.on('change', rebuildSounds);
  app.effectPresets.on('change', rebuildSounds);
  render();

  installDivider(root, splitter);

  function dropSound(key, target, replace) {
    soundNodes();
    const node = byFavorite.get(key);
    if (!node?.dragSound) { showToast('Select the sound again in the Browser.'); return; }
    player.clear();
    if (!replace) { node.onDbl(); return; }
    if (!node.preset || node.preset.type !== target?.type) {
      showToast('Drop on a matching generator to load a preset, or drop without Shift to add a channel.');
      return;
    }
    if (loadPreset(app, target, node.preset)) {
      store.selectChannel(target.id);
      showToast('Loaded “' + node.label + '” in ' + target.name + '.');
    }
  }

  return { render, dropSound, readFile: files.readFile, audioFile: files.audioFile, focusSearch, library: files.library };
}

function installDivider(root, splitter) {
  const key = 'openstudio.browser.width';
  const set = (width) => {
    const value = clamp(Math.round(width), 170, 460);
    root.style.width = value + 'px';
    splitter.setAttribute('aria-valuenow', String(value));
  };
  function save() {
    try { localStorage.setItem(key, String(root.offsetWidth)); } catch { /* session only */ }
  }
  splitter.tabIndex = 0;
  splitter.setAttribute('role', 'separator');
  splitter.setAttribute('aria-label', 'Browser width');
  splitter.setAttribute('aria-orientation', 'vertical');
  splitter.setAttribute('aria-controls', root.id);
  splitter.setAttribute('aria-valuemin', '170');
  splitter.setAttribute('aria-valuemax', '460');
  let width;
  try { width = Number(localStorage.getItem(key)); } catch { /* default width */ }
  set(width || 228);
  let drag;
  splitter.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    splitter.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, w: root.offsetWidth, id: e.pointerId };
  });
  splitter.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) set(drag.w + e.clientX - drag.x);
  });
  splitter.addEventListener('lostpointercapture', (e) => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    save();
  });
  splitter.addEventListener('dblclick', () => { set(228); save(); });
  splitter.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10;
    const values = { Home: 170, End: 460, Enter: 228, ArrowLeft: root.offsetWidth - step, ArrowRight: root.offsetWidth + step };
    if (!Object.hasOwn(values, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    set(values[e.key]);
    save();
  });
}
