import { h, noteName, rgba } from '../util.js';
import { acceptsAudio, droppedAudio } from '../samples.js';
import { showToast } from './toast.js';
import { assignSlices, sampleOnsets, equalSlices } from '../audio/slicing.js';
import { guessRoot, spreadZones } from '../audio/zones.js';
import { icon } from './icons.js';
import { createDrumPads } from './drumpads.js';
import { instrumentControls } from './instrumentcontrols.js';
import { samplerWave } from './samplerwave.js';
import { createKnob } from './knob.js';
import { showMenu } from './menu.js';
import { ENGINES, ENGINE_PRESETS, defaultParams } from '../audio/instruments.js';
import { sizeCanvas } from './draw.js';
import { T, appearance } from '../theme.js';

const TYPE_LABEL = { pads: 'Drum sampler', drum: 'Drum voice', sampler: 'Sampler', sf: 'Instrument', ...Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, v.label])) };
const iconFor = (ch) => ({ pads: 'drum', drum: 'drum', sampler: 'sampler', organ: 'keys', pluck: 'wave', sfx: 'wave', sf: ch.bank === 128 ? 'drum' : 'piano' }[ch.type] || 'synth');

export function createSettings(app) {
  const { store, wm, engine, actions } = app;
  const win = wm.create({
    id: 'settings', title: 'Channel settings', icon: 'settings', minW: 420, minH: 220,
    rect: (dw, dh) => ({ x: Math.max(20, dw / 2 - 320), y: Math.max(40, dh / 2 - 190), w: 640, h: 360 }),
    visible: false,
  });
  win.body.classList.add('cs-body');

  let chId = null, editor = null, wave = null, controls = null;
  const padMemory = new Map();
  let session = store.session;
  let knobs = new Map(); // param key (or 'vol' / 'pan') -> knob, to follow changes made elsewhere
  const channel = () => store.channel(chId);

  function open(id) {
    chId = id ?? store.selectedChannel?.id ?? null;
    if (chId == null) return;
    if (channel()?.type === 'pads') store.selectChannel(chId);
    render();
    win.show();
  }

  function touch() {
    store.dirty = true;
    store.emit('channelParams', chId);
  }

  function render() {
    const ch = channel();
    knobs = new Map();
    const wasKit = !!editor;
    editor?.dispose();
    editor = null;
    wave?.dispose();
    wave = controls = null;
    win.body.replaceChildren();
    win.body.classList.toggle('cs-sampling', ch?.type === 'sampler');
    win.body.classList.toggle('cs-pads', ch?.type === 'pads');
    if (!ch) { win.setTitle('Channel settings'); return; }
    win.setTitle(`Channel settings — ${ch.name}`);

    const nameBtn = h('button', { class: 'btn cs-name', style: { borderLeft: `4px solid ${ch.color}` } }, icon(iconFor(ch)), h('span', { title: ch.name }, ch.name));
    nameBtn.addEventListener('click', () => actions.renameChannel(ch.id));

    const vol = createKnob({ value: ch.vol, min: 0, max: 1, def: 0.78, size: 38, label: 'Volume', target: { kind: 'channel', id: ch.id, param: 'vol' }, fmt: (v) => `${Math.round((v / 0.78) * 100)}%`, onStart: () => store.checkpoint(), onChange: (v) => { ch.vol = v; store.emit('channelMix'); } });
    const pan = createKnob({ value: ch.pan, min: -1, max: 1, def: 0, size: 38, bipolar: true, label: 'Panning', target: { kind: 'channel', id: ch.id, param: 'pan' }, fmt: (v) => (Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`), onStart: () => store.checkpoint(), onChange: (v) => { ch.pan = v; store.emit('channelMix'); } });
    knobs.set('vol', vol);
    knobs.set('pan', pan);
    const head = h('div', { class: 'cs-head' },
      nameBtn,
      ch.type === 'sf' ? presetPicker(ch) : ENGINE_PRESETS[ch.type] ? enginePicker(ch) : h('span', { class: 'cs-type' }, ch.type === 'drum' ? `${TYPE_LABEL.drum} · ${ch.voice}` : TYPE_LABEL[ch.type]),
      h('div', { class: 'tb-flex' }),
      h('div', { class: 'cs-knob' }, vol, h('span', {}, 'Vol')),
      h('div', { class: 'cs-knob' }, pan, h('span', {}, 'Pan')));
    win.body.append(head);

    if (ch.type === 'pads') {
      editor = createDrumPads(app, win, ch, padMemory);
      head.querySelector('.cs-type').replaceWith(editor.summary);
      head.querySelector('.tb-flex').after(editor.files);
      win.body.append(editor.el);
      if (!wasKit && !wm.tiling && !win.maximized && (win.w < 748 || win.h < 490)) {
        const w = Math.max(win.w, 748), height = Math.max(win.h, 490);
        win.setRect(win.x - (w - win.w) / 2, win.y - (height - win.h) / 2, w, height);
        win.clampToDesktop();
      }
      return;
    }
    if (ch.type === 'sampler') win.body.append(samplerPanel(ch));

    controls = instrumentControls(store, ch);
    win.body.append(controls.grid);
    const test = h('button', { class: 'btn cs-test' }, icon('play'), 'Test note');
    test.addEventListener('click', () => engine.preview(ch, ch.rootPitch ?? 60, 0.85, 0.6));
    head.querySelector('.tb-flex').after(test);
    if (!wm.tiling && !win.maximized) {
      const room = wm.desktop.clientHeight;
      const rows = Math.ceil(controls.count / 6);
      const want = Math.min(room, 125 + rows * 91 + (ch.type === 'sampler' ? 166 + (ch.zones ? 42 : 0) : 0));
      if (win.h < want) {
        win.setRect(win.x, win.y, win.w, want);
        win.clampToDesktop();
      }
    }
  }

  /** Preset chooser for SoundFont channels (instrument family → preset, or drum kit → piece). */
  function presetPicker(ch) {
    const cat = actions.catalog();
    const isDrum = ch.bank === 128;
    const kit = cat?.kits.find((k) => k.program === ch.program);
    const current = isDrum
      ? `${kit?.name ?? 'Drum kit'}${ch.fixedKey != null ? ` · ${kit?.pieces.find((p) => p.key === ch.fixedKey)?.name ?? ch.fixedKey}` : ''}`
      : (cat?.families.flatMap((f) => f.presets).find((p) => p.bank === ch.bank && p.program === ch.program)?.name ?? 'Instrument');
    const btn = h('button', { class: 'dd cs-preset', 'data-hint': 'Change the sound' }, h('span', {}, current), h('span', { class: 'caret' }, '▼'));
    btn.addEventListener('click', () => {
      if (!cat) return;
      const r = btn.getBoundingClientRect();
      const apply = (patch) => { store.checkpoint(); Object.assign(ch, patch); touchChannel(ch); };
      const items = isDrum
        ? cat.kits.map((k) => ({
            label: k.name,
            checked: k.program === ch.program,
            submenu: [
              ...(ch.fixedKey == null ? [] : []),
              ...k.pieces.filter((p) => p.key >= 27).map((p) => ({ label: p.name, checked: ch.fixedKey === p.key && k.program === ch.program, action: () => apply({ program: k.program, ...(ch.fixedKey != null ? { fixedKey: p.key, name: p.name } : {}) }) })),
            ],
          }))
        : cat.families.map((f) => ({
            label: f.name,
            submenu: f.presets.map((p) => ({ label: p.name, checked: p.bank === ch.bank && p.program === ch.program, action: () => apply({ bank: p.bank, program: p.program, name: p.name }) })),
          }));
      showMenu(items, r.left, r.bottom);
    });
    return btn;
  }

  /** Preset chooser for the built-in generators: replaces the channel's parameters with the preset's. */
  function enginePicker(ch) {
    const cats = ENGINE_PRESETS[ch.type];
    const all = Object.values(cats).flat();
    const same = (p) => Object.entries(p.params).every(([k, v]) => ch.params[k] === v);
    const current = all.find(same);
    const btn = h('button', { class: 'dd cs-preset', 'data-hint': `Load a ${TYPE_LABEL[ch.type].toLowerCase()} preset` }, h('span', {}, current?.name ?? `${TYPE_LABEL[ch.type]} · custom`), h('span', { class: 'caret' }, '▼'));
    btn.addEventListener('click', () => {
      const r = btn.getBoundingClientRect();
      showMenu(Object.entries(cats).map(([cat, list]) => ({
        label: cat,
        submenu: list.map((p) => ({
          label: p.name, checked: same(p),
          action: () => { store.checkpoint(); ch.params = { ...defaultParams(ch.type), ...p.params }; touch(); render(); engine.preview(ch, ch.type === 'sfx' ? 60 : /bass/i.test(cat) ? 48 : 60, 0.8, 0.8); },
        })),
      })), r.left, r.bottom);
    });
    return btn;
  }

  function touchChannel(ch) {
    store.emit('channels');
    engine.preview(ch, ch.fixedKey != null || ch.bank === 128 ? (ch.rootPitch ?? 60) : 60, 0.8, 0.8);
  }

  function samplerPanel(ch) {
    const s = store.samples.get(ch.sampleId);
    wave = samplerWave(app, ch, s, setSlices);
    const { canvas } = wave;
    const load = h('button', { class: 'btn cs-load', 'data-hint': 'Load a sample or drop audio on the waveform' },
      icon('open'), h('span', { title: s?.name }, s ? s.name : 'Load sample…'));
    load.addEventListener('click', () => actions.addSamplerFromFile(undefined, ch));
    const root = h('button', { class: 'dd', 'data-hint': 'Root note: the key that plays the sample at its own pitch (with slices: the key of the first slice)' }, h('span', {}, `Root ${noteName(ch.rootPitch ?? 60)}`), h('span', { class: 'caret' }, '▼'));
    root.addEventListener('click', () => {
      const r = root.getBoundingClientRect();
      const max = Math.max(0, 128 - (ch.slices?.length || 1));
      showMenu(Array.from({ length: 1 + Math.floor(max / 12) }, (_, oct) => ({
        label: `Octave ${oct}`, checked: Math.floor(ch.rootPitch / 12) === oct,
        submenu: Array.from({ length: Math.min(12, max - oct * 12 + 1) }, (_, k) => {
          const pitch = oct * 12 + k;
          return { label: noteName(pitch), checked: ch.rootPitch === pitch, action: () => {
            if (ch.rootPitch === pitch) return;
            store.checkpoint();
            assignSlices(ch, ch.slices, pitch);
            touch(); store.emit('channels');
          } };
        }),
      })), r.left, r.bottom);
    });
    const sliceBtn = h('button', { class: 'dd', 'data-hint': 'Chop the sample into slices played from the root key up (like FL Studio\'s Slicex)' }, h('span', {}, ch.slices?.length ? `${ch.slices.length} slices` : 'Slice'), h('span', { class: 'caret' }, '▼'));
    sliceBtn.addEventListener('click', () => {
      const r = sliceBtn.getBoundingClientRect();
      const ready = !!s?.buffer;
      showMenu([
        { label: 'Auto-slice at the hits', disabled: !ready, action: () => sliceAuto(ch, 0.5) },
        { label: 'Auto-slice (more slices)', disabled: !ready, action: () => sliceAuto(ch, 0.85) },
        { label: 'Auto-slice (fewer slices)', disabled: !ready, action: () => sliceAuto(ch, 0.2) },
        { label: 'Equal slices', disabled: !ready, submenu: [2, 4, 8, 16, 32, 64, 128].map((n) => ({ label: `${n}`, action: () => setSlices(ch, equalSlices(n)) })) },
        { separator: true },
        { label: 'Slices → pattern (plays the loop in time)', disabled: !ch.slices?.length, action: () => actions.slicesToPattern(ch.id) },
        { label: 'Clear slices', disabled: !ch.slices?.length, action: () => setSlices(ch, null) },
      ], r.left, r.bottom);
    });
    const zoned = ch.zones?.length > 0;
    const zonesBtn = h('button', { class: 'dd', 'data-hint': 'Multi-sample: map several samples across the keyboard, each from its own root key (sampled pianos, strings, kits)' }, h('span', {}, zoned ? `${ch.zones.length} zones` : 'Zones'), h('span', { class: 'caret' }, '▼'));
    zonesBtn.addEventListener('click', () => {
      const r = zonesBtn.getBoundingClientRect();
      showMenu([
        { label: 'Add samples as zones…', action: () => addZones(ch) },
        { label: 'Re-map key ranges from the roots', disabled: !zoned, action: () => setZones(ch, spreadZones(ch.zones)) },
        { label: 'Clear zones', disabled: !zoned, action: () => setZones(ch, null) },
      ], r.left, r.bottom);
    });
    // with zones each sample has its own root, and slicing is for single samples
    const edit = h('button', { class: 'btn', disabled: !s, onClick: () => actions.editSample(ch.sampleId,
      zoned || ch.slices?.length ? undefined : { kind: 'sampler', channel: ch.id }) }, icon('wave'), 'Edit sample');
    const tools = h('div', { class: 'cs-sampler-tools' }, load, edit, ...(zoned ? [] : [root, sliceBtn]), zonesBtn);
    const wrap = h('div', { class: 'cs-sampler' }, tools, canvas);
    wrap.addEventListener('dragover', (e) => {
      if (!acceptsAudio(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      wrap.classList.add('drop');
    });
    wrap.addEventListener('dragleave', (e) => { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('drop'); });
    wrap.addEventListener('drop', (e) => {
      wrap.classList.remove('drop');
      if (!acceptsAudio(e.dataTransfer)) return;
      const files = droppedAudio(e.dataTransfer, app.browser);
      if (!files.length) return;
      e.preventDefault();
      if (e.shiftKey) addZones(ch, files);
      else actions.addSamplerFromFile(files, ch);
    });
    if (zoned) {
      const map = h('canvas', { class: 'cs-keymap', 'data-hint': 'Zones across the keyboard — click to hear a key, right-click a zone to change its root or velocity range or remove it' });
      wrap.append(map);
      requestAnimationFrame(() => drawKeymap(map, ch));
      keymapInteraction(map, ch);
    }
    return wrap;
  }

  function setZones(ch, zones) {
    store.checkpoint();
    if (zones?.length) ch.zones = zones; else delete ch.zones;
    if (zones?.length && !zones.some((z) => z.sampleId === ch.sampleId)) ch.sampleId = zones[0].sampleId; // the waveform shows a zone in use
    touch();
    store.emit('channels');
    render();
  }

  const monoOf = (b) => {
    const mono = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / b.numberOfChannels; }
    return mono;
  };

  /** Load samples as zones: roots come from the file names (checked by ear) and the key ranges meet halfway. */
  async function addZones(ch, input) {
    const previous = JSON.stringify(ch);
    const files = await actions.prepareSamples(input);
    if (!files.length || store.channel(ch.id) !== ch) return;
    const zones = ch.zones?.map((z) => ({ ...z })) ?? [];
    if (!zones.length && ch.sampleId != null) {
      // the sample already loaded becomes the first zone
      const s = store.samples.get(ch.sampleId);
      const b = await engine.ensureSample(ch.sampleId).catch(() => null);
      const root = (ch.rootPitch ?? 60) !== 60 || !s ? (ch.rootPitch ?? 60) : guessRoot(s.name, b && monoOf(b), b?.sampleRate ?? 44100, 60);
      zones.push({ sampleId: ch.sampleId, root });
    }
    if (store.channel(ch.id) !== ch) return;
    if (JSON.stringify(ch) !== previous) { showToast('Sampler changed during import. Check the zones and try again.'); return; }
    const roots = files.map((f) => guessRoot(f.name, monoOf(f.buffer), f.buffer.sampleRate, 60));
    store.transaction(() => {
      files.forEach((f, i) => {
        const sampleId = f.id ?? store.addSample(f.name, f.data, f.buffer);
        zones.push({ sampleId, root: roots[i] });
      });
      ch.sampleId ??= zones[0].sampleId;
      if (!ch.zones && files.length > 1 && /^Sampler( \d+)?$/.test(ch.name)) ch.name = files[0].name.replace(/[\s_-]*[a-g](#|b)?-?\d?\.[^.]+$/i, '') || ch.name;
      assignSlices(ch, null);
      setZones(ch, spreadZones(zones));
    });
  }

  const KEY_LO = 21; // A0 .. C8: the piano range is what the strip shows
  const KEY_HI = 108;
  function drawKeymap(canvas, ch) {
    const w = canvas.clientWidth || 560;
    const hh = 34;
    const ctx = canvas.getContext('2d');
    sizeCanvas(canvas, ctx, w, hh);
    const kw = w / (KEY_HI - KEY_LO + 1);
    const xOf = (k) => (Math.max(KEY_LO, Math.min(KEY_HI + 1, k)) - KEY_LO) * kw;
    ctx.fillStyle = T.waveBg;
    ctx.fillRect(0, 0, w, hh);
    // the keyboard along the bottom
    for (let k = KEY_LO; k <= KEY_HI; k++) {
      const black = [1, 3, 6, 8, 10].includes(k % 12);
      ctx.fillStyle = black ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.75)';
      ctx.fillRect(xOf(k) + 0.5, hh - 9, Math.max(1, kw - 1), 9);
    }
    ctx.font = '10px "Noto Sans", sans-serif';
    ctx.textBaseline = 'top';
    ch.zones.forEach((z, i) => {
      const x0 = xOf(z.lo), x1 = xOf(z.hi + 1);
      if (x1 <= x0) return;
      const layered = z.vlo != null || z.vhi != null;
      const top = layered ? 2 + (1 - (z.vhi ?? 1)) * 20 : 2;
      const bottom = layered ? 2 + (1 - (z.vlo ?? 0)) * 20 : 22;
      ctx.fillStyle = rgba(ch.color, i % 2 ? 0.45 : 0.7);
      ctx.fillRect(x0 + 0.5, top, x1 - x0 - 1, bottom - top);
      const rx = xOf(z.root) + kw / 2;
      ctx.fillStyle = T.text;
      ctx.fillRect(Math.round(rx), top, 1, bottom - top);
      if (x1 - x0 > 28 && (z.vhi ?? 1) >= 1) ctx.fillText(noteName(z.root), x0 + 3, top + 1); // one label per stack of layers
    });
  }

  function keymapInteraction(canvas, ch) {
    const keyAt = (e) => { const r = canvas.getBoundingClientRect(); return Math.round(KEY_LO - 0.5 + ((e.clientX - r.left) / r.width) * (KEY_HI - KEY_LO + 1)); };
    const zoneAt = (e) => { const k = keyAt(e); return ch.zones.find((z) => k >= z.lo && k <= z.hi); };
    canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) engine.preview(ch, keyAt(e), 0.85, 1.2); });
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const z = zoneAt(e);
      if (!z) return;
      const i = ch.zones.indexOf(z);
      const edit = (fn) => { const zones = ch.zones.map((x) => ({ ...x })); fn(zones[i], zones); setZones(ch, zones.filter(Boolean)); };
      const name = store.samples.get(z.sampleId)?.name ?? 'Zone';
      showMenu([
        { label: name, disabled: true },
        { label: 'Root note', submenu: [1, 2, 3, 4, 5, 6, 7].map((oct) => ({ label: `Octave ${oct}`, submenu: Array.from({ length: 12 }, (_, k) => oct * 12 + k).map((p) => ({ label: noteName(p), checked: z.root === p, action: () => edit((x) => { x.root = p; }) })) })) },
        { label: 'Velocity', submenu: [['All velocities', null, null], ['Soft (0–50%)', 0, 0.5], ['Hard (50–100%)', 0.5, 1]].map(([label, lo, hi]) => ({ label, checked: (z.vlo ?? null) === lo && (z.vhi ?? null) === hi, action: () => edit((x) => { if (lo == null) { delete x.vlo; delete x.vhi; } else { x.vlo = lo; x.vhi = hi; } }) })) },
        { label: 'Remove zone', disabled: ch.zones.length < 2, action: () => edit((_, zones) => { zones[i] = null; }) },
      ], e.clientX, e.clientY);
    });
  }

  function setSlices(ch, slices) {
    if (slices?.length > 128) { showToast('A sampler can map at most 128 slices.'); return; }
    const previous = ch.rootPitch;
    store.checkpoint();
    assignSlices(ch, slices);
    if (ch.rootPitch !== previous) showToast('Root moved to ' + noteName(ch.rootPitch) + (slices ? ' to fit every slice.' : '.'));
    touch();
    store.emit('channels');
  }

  function sliceAuto(ch, sensitivity) {
    const buffer = store.samples.get(ch.sampleId)?.buffer;
    if (buffer) setSlices(ch, sampleOnsets(buffer, { reverse: ch.params.reverse, sensitivity }));
  }

  // a MIDI controller, automation editing or an agent changed a value: move the knobs, don't rebuild
  store.on('channelParams', (id) => {
    const ch = channel();
    if (!win.visible || id !== chId || !ch) return;
    editor?.syncParams();
    controls?.refresh();
    wave?.refresh();
  });
  store.on('channelMix', () => {
    const ch = channel();
    if (!win.visible || !ch) return;
    knobs.get('vol')?.setValue(ch.vol);
    knobs.get('pan')?.setValue(ch.pan);
  });
  store.on('selection', () => { if (win.visible && store.selectedChannel && store.selectedChannel.id !== chId) { chId = store.selectedChannel.id; render(); } });
  store.on('channels', () => { if (win.visible) render(); });
  appearance.on('change', () => { if (win.visible) render(); });
  store.on('soundfontReady', () => { if (win.visible && channel()?.type === 'sf') render(); });
  store.on('sampleReady', (id) => { if (win.visible && channel()?.sampleId === id) wave?.refresh(); });
  store.on('project', () => {
    if (session !== store.session) { padMemory.clear(); session = store.session; }
    if (win.visible) { chId = store.selectedChannel?.id ?? null; render(); }
  });
  win.on('hide', () => { editor?.dispose(); editor = null; wave?.dispose(); wave = null; });
  win.on('show', () => {
    if (!editor && !wave && ['sampler', 'pads'].includes(channel()?.type)) render();
  });

  return { open, win, update: () => { if (win.visible && !win.collapsed) editor?.update(); } };
}
