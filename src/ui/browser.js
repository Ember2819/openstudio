import { h, clamp } from '../util.js';
import { automationName, describeTarget } from '../automation.js';
import { icon } from './icons.js';
import { ENGINE_PRESETS, ENGINES, DRUM_KIT, defaultParams } from '../audio/instruments.js';
import { newSlot } from '../mixerroutes.js';
import { EFFECT_DEFS, EFFECT_GROUPS } from '../audio/effects.js';
import { showMenu } from './menu.js';
import { messageDialog } from './dialog.js';
import { filterBrowser } from './browserfilter.js';

const channelIcon = (c) => ({ pads: 'drum', drum: 'drum', sampler: 'sampler', organ: 'keys', pluck: 'wave', sfx: 'wave', sf: c.bank === 128 ? 'drum' : 'piano' }[c.type] || 'synth');

export function createBrowser(app) {
  const { store, engine, wm, actions } = app;
  const root = document.getElementById('browser');
  const splitter = document.getElementById('browser-splitter');

  const search = h('input', { type: 'search', placeholder: 'Search sounds and effects', 'aria-label': 'Search browser', class: 'br-search' });
  const tree = h('div', { class: 'br-tree', role: 'tree', 'aria-label': 'Browser', tabIndex: 0 });
  const open = new Set(['Current project', 'Instruments', 'Sample folders']);
  const collapsed = new Set(); // folders closed while searching
  const starKey = 'openstudio.browser.stars';
  let stars = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(starKey));
    if (Array.isArray(saved)) stars = new Set(saved.filter((s) => typeof s === 'string'));
  } catch { /* storage unavailable */ }
  let selectedPath = null;
  let tab = 'All';
  const tabs = ['All', 'Project', 'Starred'].map((name) => h('button', {
    class: 'br-tab', 'aria-pressed': String(name === tab),
    onClick: () => {
      tab = name;
      tabs.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.textContent === name)));
      collapsed.clear();
      tree.scrollTop = 0;
      render();
    },
  }, name === 'Starred' ? icon('star') : null, name));
  const collapse = h('button', { class: 'win-btn', 'data-hint': 'Collapse folders', onClick: () => {
    open.clear();
    if (search.value.trim()) for (const row of tree.querySelectorAll('.folder')) collapsed.add(row.dataset.path);
    render();
  } }, icon('minimize'));
  const header = h('div', { class: 'br-header' }, icon('browser'), h('span', { class: 'br-title' }, 'Browser'), collapse);
  root.append(header, h('div', { class: 'br-query' }, icon('zoom'), search), h('div', { class: 'br-tabs' }, tabs), tree);

  const spec = (type, extra) => ({ type, params: defaultParams(type), ...extra });
  /** Audition low sounds low, so a bass preset is judged where it will be played. */
  const previewPitch = (type, cat) => (cat === 'Bass' || /bass/i.test(cat) ? 48 : type === 'sfx' ? 60 : 60);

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

  // ---------------------------------------------------------------- sample folders on disk
  const libApi = window.studioAPI?.library;
  const lib = { folders: [], dirs: new Map(), data: new Map(), decoded: new Map() };
  const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
  if (libApi) libApi.folders().then((f) => { lib.folders = f; render(); }).catch(() => {});

  async function loadDir(dir) {
    lib.dirs.set(dir, 'loading');
    try { lib.dirs.set(dir, await libApi.list(dir)); } catch (err) { lib.dirs.set(dir, err); }
    render();
  }
  /** File contents, cached for the last few files (previews and adding the same file twice). */
  async function readFile(file) {
    if (lib.data.has(file)) return lib.data.get(file);
    const data = await libApi.read(file);
    lib.data.set(file, data);
    if (lib.data.size > 24) lib.data.delete(lib.data.keys().next().value);
    return data;
  }
  let previewSrc = null, previewRequest = 0;
  async function previewFile(file) {
    const request = ++previewRequest;
    try {
      engine.ensure();
      let buf = lib.decoded.get(file);
      if (!buf) {
        buf = await engine.decodeSample(await readFile(file));
        lib.decoded.set(file, buf);
        if (lib.decoded.size > 24) lib.decoded.delete(lib.decoded.keys().next().value);
      }
      if (request !== previewRequest) return; // another sound was selected during decoding
      try { previewSrc?.stop(); } catch { /* already finished */ }
      const src = engine.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(engine.track(0).input);
      src.start();
      previewSrc = src;
    } catch (err) {
      console.warn('Preview failed', err);
    }
  }
  const audioFile = (path) => ({ name: baseName(path), arrayBuffer: () => readFile(path), buffer: lib.decoded.get(path) });
  const addFileAsChannel = (path) => actions.addSamplerFromFile([audioFile(path)]);
  function fileNode(path) {
    return {
      label: baseName(path), icon: 'wave', dragFile: path, favorite: `file:${path}`,
      hint: 'Click to preview · double-click to add a sampler channel · drag to the playlist or channel rack',
      onClick: () => previewFile(path), onDbl: () => addFileAsChannel(path),
    };
  }
  function dirNodes(dir) {
    const e = lib.dirs.get(dir);
    if (!e || e === 'loading') return [{ label: 'Loading…', icon: 'wave' }];
    if (e instanceof Error) return [{ label: 'Cannot read this folder', icon: 'wave' }];
    if (!e.length) return [{ label: '(no audio files)', icon: 'wave' }];
    return e.map((x) => (x.dir
      ? { label: x.name, icon: 'folder', lazy: x.path, children: dirNodes(x.path) }
      : fileNode(x.path)));
  }
  function libraryNode() {
    const add = { label: 'Add a folder…', icon: 'plus', onClick: async () => { lib.folders = await libApi.add(); render(); } };
    return {
      label: 'Sample folders', icon: 'folder',
      children: [
        ...lib.folders.map((f) => ({
          label: baseName(f), icon: 'folder', lazy: f, children: dirNodes(f), hint: f,
          onContext: (e) => showMenu([
            { label: 'Refresh', action: () => { for (const k of [...lib.dirs.keys()]) if (k.startsWith(f)) lib.dirs.delete(k); render(); } },
            { label: 'Remove from the browser', action: async () => { lib.folders = await libApi.remove(f); render(); } },
          ], e.clientX, e.clientY),
        })),
        add,
      ],
    };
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
              label: c.name, icon: channelIcon(c), color: c.color,
              onClick: () => { store.selectChannel(c.id); engine.preview(c, c.rootPitch ?? 60); },
              onDbl: () => wm.get('piano').show(),
            })),
          },
          {
            label: 'Patterns', icon: 'pattern',
            children: proj.patterns.map((p) => ({
              label: p.name, icon: 'pattern', color: p.color, dragPattern: p.id,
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
          ...[...store.samples.entries()].map(([id, s]) => ({
            label: s.name, icon: 'wave', dragSample: id,
            onContext: (e) => showMenu([
              { label: 'Edit sample…', action: () => actions.editSample(id) },
              { label: 'Open in new sampler', action: () => actions.addSamplerFromFile([{ id }]) },
            ], e.clientX, e.clientY),
            onClick: () => engine.previewSpec({ type: 'sampler', sampleId: id, params: defaultParams('sampler') }),
            onDbl: () => store.addChannel({ name: s.name.replace(/\.[^.]+$/, ''), type: 'sampler', sampleId: id }),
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
    sounds = [
      ...soundfontNodes(),
      ...Object.entries(ENGINE_PRESETS).map(([type, cats]) => ({
        label: type === 'synth' ? 'Synth presets' : `${ENGINES[type].label} presets`, icon: 'folder',
        children: Object.entries(cats).map(([cat, list]) => ({
          label: cat, icon: 'folder',
          children: list.map((p) => ({
            label: p.name, icon: ENGINES[type].icon,
            onClick: () => engine.previewSpec({ type, params: { ...defaultParams(type), ...p.params } }, previewPitch(type, cat)),
            onDbl: () => actions.addChannel(type, p),
          })),
        })),
      })),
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
          { label: 'Sampler…', icon: 'sampler', onDbl: () => actions.addSamplerFromFile(), onClick: () => {} },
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
    ];
    const index = (nodes, parent) => {
      for (const node of nodes) {
        const path = parent ? `${parent}/${node.label}` : node.label;
        if (node.children) index(node.children, path);
        else if (node.onDbl) {
          node.favorite = `sound:${path}`;
          byFavorite.set(node.favorite, node);
        }
      }
    };
    index(sounds, '');
    return sounds;
  }

  function nodes() {
    if (tab === 'Project') { const [current, samples] = projectNodes(); return [...current.children, samples]; }
    if (tab === 'Starred') {
      soundNodes();
      const list = [];
      for (const key of stars) {
        const file = key.slice(5);
        if (key.startsWith('file:') && lib.folders.some((dir) => file.startsWith(dir + '/') || file.startsWith(dir + '\\'))) list.push(fileNode(file));
        else if (byFavorite.has(key)) list.push(byFavorite.get(key));
      }
      return list;
    }
    const [current, samples] = projectNodes();
    return [current, ...(libApi ? [libraryNode()] : []), samples, ...soundNodes()];
  }

  function addEffect(type) {
    const track = store.project.selected.mixer;
    const slots = store.project.mixer[track].fx;
    const free = slots.findIndex((s) => !s);
    if (free < 0) { messageDialog('No free effect slots', 'Choose another mixer track or remove an effect to make room.'); return; }
    let slot;
    try { slot = newSlot(store, track, type); }
    catch (err) { messageDialog('Effect input', err.message); return; }
    store.checkpoint();
    slots[free] = slot;
    engine.syncFx(track);
    store.emit('mixerSelection');
    wm.get('mixer').show();
    store.emit('mixer');
  }

  function selectRow(row) {
    tree.querySelector('.selected')?.classList.remove('selected');
    row.classList.add('selected');
    selectedPath = row.dataset.path;
    tree.setAttribute('aria-activedescendant', row.id);
  }

  function favoriteButton(node) {
    const key = node.favorite;
    const button = h('button', { class: 'br-star', tabIndex: -1, 'aria-label': `Star ${node.label}`, 'aria-pressed': String(stars.has(key)) }, icon('star'));
    button.addEventListener('dblclick', (e) => e.stopPropagation());
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      if (stars.has(key)) stars.delete(key); else stars.add(key);
      try { localStorage.setItem(starKey, JSON.stringify([...stars])); } catch { /* session only */ }
      button.setAttribute('aria-pressed', String(stars.has(key)));
      if (tab === 'Starred') render();
    });
    return button;
  }

  // A new route, renamed insert or deleted curve changes the tree.
  // Dragging clips and faders should leave existing rows mounted.
  const projectKey = () => JSON.stringify([
    store.project.automations.map((a) => [a.id, a.color, automationName(store, a), describeTarget(store, a.target)]),
    [...store.usedMixerTracks()].map((i) => [i, store.project.mixer[i].name, store.project.mixer[i].color]),
  ]);
  let outline;
  function render() {
    outline = projectKey();
    const q = search.value.trim().toLowerCase();
    const fragment = document.createDocumentFragment();
    let count = 0;
    tree.removeAttribute('aria-activedescendant');
    const walk = (list, depth, parentPath) => {
      for (const node of list) {
        const path = node.path || node.favorite || node.lazy || (parentPath ? `${parentPath}/${node.label}` : node.label);
        const isOpen = q ? !collapsed.has(path) : open.has(path);
        const folder = !!node.children;
        const drag = node.dragFile != null ? ['file', node.dragFile]
          : node.dragSample != null ? ['sample', node.dragSample]
          : node.dragPattern != null ? ['pattern', node.dragPattern]
          : node.dragAutomation != null ? ['automation', node.dragAutomation]
          : node.dragEffect ? ['effect', node.dragEffect] : null;
        const row = h('div', {
          id: `br-row-${++count}`, role: 'treeitem', 'aria-level': depth + 1,
          'aria-expanded': folder ? String(isOpen) : null,
          dataset: { path }, class: `br-row${folder ? ' folder' : ''}${selectedPath === path ? ' selected' : ''}`,
          style: { paddingLeft: `${8 + depth * 14}px` },
          'data-hint': node.hint || (folder ? '' : node.onDbl ? 'Click to preview · double-click to add' : ''),
          draggable: !!drag,
        },
        folder ? h('span', { class: `br-caret${isOpen ? ' open' : ''}` }, icon('chevronRight')) : h('span', { class: 'br-caret-pad' }),
        h('span', { class: 'br-ico', style: node.color ? { color: node.color } : null }, icon(node.icon)),
        h('span', { class: 'br-label' }, node.label), node.favorite ? favoriteButton(node) : null);
        if (selectedPath === path) tree.setAttribute('aria-activedescendant', row.id);
        row.addEventListener('click', (e) => {
          selectRow(row);
          if (folder) {
            const set = q ? collapsed : open;
            if (set.has(path)) set.delete(path); else set.add(path);
            render();
          } else if (e.detail <= 1) {
            // Keep the original target mounted for the second click of a double-click.
            previewRequest++;
            if (previewSrc) { previewSrc.stop(); previewSrc = null; }
            node.onClick?.();
          }
        });
        if (node.onDbl) row.addEventListener('dblclick', node.onDbl);
        if (node.onContext) row.addEventListener('contextmenu', (e) => { e.preventDefault(); node.onContext(e); });
        if (node.lazy && isOpen && !lib.dirs.has(node.lazy)) loadDir(node.lazy);
        if (drag) row.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData(`text/openstudio-${drag[0]}`, String(drag[1]));
          e.dataTransfer.effectAllowed = 'copy';
        });
        fragment.append(row);
        if (folder && isOpen) walk(node.children, depth + 1, path);
      }
    };
    walk(filterBrowser(nodes(), q), 0, '');
    if (!count) fragment.append(h('p', { class: 'br-empty' }, q ? 'No matches' : 'Star a sound, sample or effect to find it here.'));
    tree.replaceChildren(fragment);
  }

  function focusSearch() {
    if (!app.browserVisible()) actions.toggleBrowser();
    search.focus();
    search.select();
  }
  search.addEventListener('input', () => { collapsed.clear(); tree.scrollTop = 0; render(); });
  search.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (search.value) { search.value = ''; collapsed.clear(); render(); }
      else search.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      tree.focus();
      const first = tree.querySelector('.br-row:not(.folder)') || tree.querySelector('.br-row');
      if (first) { selectRow(first); first.scrollIntoView({ block: 'nearest' }); }
    }
  });
  tree.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const row = tree.querySelector('.selected');
    const first = tree.querySelector('.br-row');
    const folder = row?.classList.contains('folder');
    const expanded = row?.getAttribute('aria-expanded') === 'true';
    let next;
    if (e.key === 'ArrowDown') next = row?.nextElementSibling || (!row ? first : null);
    else if (e.key === 'ArrowUp') next = row?.previousElementSibling || (!row ? first : null);
    else if (e.key === 'ArrowRight' && folder) { if (!expanded) row.click(); else next = row.nextElementSibling; }
    else if (e.key === 'ArrowLeft' && row) {
      if (expanded) row.click();
      else {
        next = row.previousElementSibling;
        while (next && Number(next.ariaLevel) >= Number(row.ariaLevel)) next = next.previousElementSibling;
      }
    } else if (e.key === 'Enter' && row) {
      row.click();
      if (!folder) row.dispatchEvent(new MouseEvent('dblclick'));
    } else if (row && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { clientX: rect.left + 32, clientY: rect.bottom, cancelable: true }));
    } else if (e.key === ' ' && row && !folder) row.click();
    else if (e.key === '*' && row) row.querySelector('.br-star')?.click();
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (next) { selectRow(next); next.scrollIntoView({ block: 'nearest' }); }
  });
  for (const evt of ['project', 'channels', 'patterns', 'sampleReady']) store.on(evt, render);
  for (const evt of ['playlist', 'mixer', 'pads']) store.on(evt, () => { if (outline !== projectKey()) render(); });
  store.on('soundfontReady', () => { sounds = null; byFavorite.clear(); render(); });
  render();

  // splitter
  let drag = null;
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, w: root.offsetWidth };
  });
  splitter.addEventListener('pointermove', (e) => {
    if (!drag) return;
    root.style.width = `${clamp(drag.w + e.clientX - drag.x, 170, 460)}px`;
  });
  splitter.addEventListener('lostpointercapture', () => { drag = null; });

  return { render, readFile, audioFile, focusSearch };
}
