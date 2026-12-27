import { h, clamp, COLORS, faderToGain, fmtDb } from '../util.js';
import { icon } from './icons.js';
import { createKnob, hint, showAutomationMenu } from './knob.js';
import { showMenu } from './menu.js';
import { promptDialog } from './dialog.js';
import { MIXER_TRACKS } from '../state.js';
import { EFFECT_DEFS, defaultEffectParams, effectMenu } from '../audio/effects.js';
import { overlayScrollbars, wheelScrollsHorizontally } from './scrollbars.js';
import { GROUPS, GROUP_COLORS, groupMates, setGroupVolume, setGroupFlag, validGroup } from '../mixergroups.js';
import { T, appearance } from '../theme.js';
import { dbToFader, undoGate, fedTracks, faderDrag, meterState, stepMeter, meterQuiet, meterFrame, METER_FRAME, sendMenu } from './mixerlogic.js';

const METER_W = 12;
const THUMB_H = 16;
// Strips are built when the mixer first opens, not at startup: the first ones at once (enough to fill a wide
// window), the rest a few at a time while the app is idle.
const FIRST_STRIPS = 32;
const STRIP_BATCH = 8;
const ZERO = [0, 0];

const SCALE_MARKS = [6, 0, -6, -12, -24, -48].map((db) => [db > 0 ? `+${db}` : String(db), dbToFader(db)]);
/** CSS offset from the bottom of the fader for a position; the thumb's centre travels the same line. */
const faderOffset = (v) => `calc(${v} * (100% - ${THUMB_H}px) + ${THUMB_H / 2}px)`;
const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 250 }) : setTimeout(fn, 16));

export function createMixer(app) {
  const { store, wm, engine } = app;

  const win = wm.create({
    id: 'mixer', title: 'Mixer — Master', icon: 'mixer', minW: 520, minH: 330,
    rect: (dw, dh) => ({ x: 20, y: Math.max(20, dh - 490), w: Math.min(dw - 40, 1100), h: 470 }),
    visible: false,
  });

  const strips = []; // strips[i] is track i; built in order, so the array never has holes
  const stripsEl = h('div', { class: 'mx-strips' });
  const masterHolder = h('div', { class: 'mx-master' });
  const fxPanel = h('div', { class: 'mx-fx' });
  win.body.classList.add('mx-body');
  const stripsScroll = h('div', { class: 'mx-scroll' }, stripsEl);
  const stripsPane = h('div', { class: 'mx-scroll-wrap' }, stripsScroll);
  win.body.append(masterHolder, stripsPane, fxPanel);
  overlayScrollbars(stripsScroll, { host: stripsPane, y: false });
  wheelScrollsHorizontally(stripsScroll);

  const mixer = () => store.project.mixer;
  const fed = () => fedTracks(store.project, app.recorder?.monitorTrack != null ? [app.recorder.monitorTrack] : []);

  // only strips in (or near) view draw their meters
  const onScreen = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const en of entries) {
        const s = strips[Number(en.target.dataset.track)];
        if (!s) continue;
        s.onScreen = en.isIntersecting;
        if (s.onScreen) s.frame.fill(NaN); // its canvas may be stale
      }
    }, { root: stripsScroll, rootMargin: '0px 80px' })
    : null;

  // ------------------------------------------------------------------ strips
  function buildStrip(i, routed) {
    const m = () => mixer()[i];
    const name = h('button', { class: 'mx-name', 'data-hint': 'Click to select · double-click to rename · right-click for options' }, i === 0 ? 'Master' : String(i));
    const label = h('div', { class: 'mx-label' });
    const rename = async () => {
      const v = (await promptDialog('Rename mixer track', m().name))?.trim();
      if (!v || v === m().name) return;
      store.checkpoint();
      m().name = v;
      store.emit('mixer');
    };
    name.addEventListener('click', () => select(i));
    name.addEventListener('dblclick', rename);
    name.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // like FL Studio: with another track selected, right-click a track to route the selected one into it
      const from = store.project.selected.mixer;
      const src = mixer()[from];
      const canRoute = from > 0 && from !== i && !store.wouldCycle(from, i);
      const route = (only) => {
        store.checkpoint();
        if (only) store.removeBindings((t) => t.kind === 'send' && t.track === from && t.to !== i);
        if (only && i === 0) { src.sends = {}; delete src.master; } else if (only) { src.sends = { [i]: 0.8 }; src.master = false; }
        else src.sends[i] = src.sends[i] ?? 0.8;
        store.emit('mixer');
      };
      showMenu([
        ...(canRoute ? [
          { label: `Route “${src.name}” to this track only`, action: () => route(true) },
          ...(i > 0 ? [{ label: `Send “${src.name}” to this track too`, disabled: src.sends[i] != null, action: () => route(false) }] : []),
          { separator: true },
        ] : []),
        { label: 'Rename…', action: rename },
        { label: 'Color', submenu: COLORS.map((c) => ({ label: ' ', swatch: c, action: () => {
          if (m().color === c) return;
          store.checkpoint();
          m().color = c;
          store.emit('mixer');
        } })) },
        ...(i > 0 ? [{ label: 'Group', submenu: [
          { label: 'None', checked: !m().group, action: () => setGroup(null) },
          ...Array.from({ length: GROUPS }, (_, g) => ({ label: `Group ${g + 1}`, swatch: GROUP_COLORS[g], checked: m().group === g + 1, action: () => setGroup(g + 1) })),
        ] }] : []),
        { label: 'Reset', action: () => { store.resetMixer(i); engine.syncFx(i); store.emit('mixer'); } },
      ], e.clientX, e.clientY);
    });

    const setGroup = (g) => {
      if ((m().group || null) === g) return;
      store.checkpoint();
      if (g) m().group = g; else delete m().group;
      store.emit('mixer');
    };

    // a click on the knob that moves nothing leaves no undo step
    const panUndo = undoGate(store);
    const pan = createKnob({
      value: m().pan, min: -1, max: 1, def: 0, size: 26, bipolar: true, label: 'Pan',
      fmt: (v) => (Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`),
      onStart: () => panUndo.arm(),
      target: { kind: 'mixer', track: i, param: 'pan' },
      onChange: (v) => { panUndo.commit(); m().pan = v; store.emit('mixer'); },
    });

    // fader
    const thumb = h('div', { class: 'mx-thumb' });
    const rail = h('div', { class: 'mx-rail' });
    const scale = h('div', { class: 'mx-scale' }, SCALE_MARKS.map(([t, v]) => h('span', { style: { bottom: faderOffset(v) } }, t)));
    const fader = h('div', { class: 'mx-fader', 'data-hint': 'Volume — drag, scroll or double-click to reset', role: 'slider', tabindex: 0, 'aria-label': i === 0 ? 'Master volume' : `Insert ${i} volume`, 'aria-valuemin': 0, 'aria-valuemax': 100 }, rail, thumb);
    const db = h('div', { class: 'mx-db' });
    const showVol = (vol) => {
      thumb.style.bottom = `calc(${vol} * (100% - ${THUMB_H}px))`;
      const text = fmtDb(faderToGain(vol));
      fader.setAttribute('aria-valuenow', String(Math.round(vol * 100)));
      fader.setAttribute('aria-valuetext', `${text} dB`);
      db.textContent = text;
    };
    // drags, wheel bursts, key bursts and resets are an undo step each, but only when they move something
    const volUndo = undoGate(store);
    // grouped tracks follow (Alt moves this one alone)
    const setVol = (v, alone = false) => {
      v = clamp(v, 0, 1);
      if (v === m().vol) return;
      volUndo.commit();
      setGroupVolume(mixer(), i, v, { alone });
      hint.set(`Track ${i}: ${fmtDb(faderToGain(m().vol))} dB${!alone && groupMates(mixer(), i).length ? ` · group ${m().group}` : ''}`);
      store.emit('mixer');
    };
    // pointer moves can come faster than frames: apply the latest once per frame
    let drag = null;
    let moveRaf = 0;
    const applyMove = () => {
      if (moveRaf) cancelAnimationFrame(moveRaf);
      moveRaf = 0;
      if (!drag?.pending) return;
      const { y, fine } = drag.pending;
      drag.pending = null;
      const r = faderDrag(drag.anchor, y, fine, m().vol);
      drag.anchor = r.anchor;
      setVol(r.vol, drag.alone);
    };
    const endDrag = () => { applyMove(); drag = null; };
    fader.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      select(i);
      fader.setPointerCapture?.(e.pointerId);
      volUndo.arm();
      drag = { anchor: { y: e.clientY, vol: m().vol, h: Math.max(1, fader.getBoundingClientRect().height - THUMB_H), fine: e.shiftKey }, alone: e.altKey, pending: null };
    });
    fader.addEventListener('pointermove', (e) => {
      if (!drag) return;
      drag.pending = { y: e.clientY, fine: e.shiftKey };
      if (!moveRaf) moveRaf = requestAnimationFrame(applyMove);
    });
    fader.addEventListener('pointerup', endDrag);
    fader.addEventListener('pointercancel', endDrag);
    fader.addEventListener('lostpointercapture', endDrag);
    fader.addEventListener('dblclick', () => { volUndo.arm(); setVol(0.8, true); }); // a reset is for this track only
    fader.addEventListener('contextmenu', (e) => showAutomationMenu(e, { kind: 'mixer', track: i, param: 'vol' }));
    // keyboard: arrows (Shift finer), Page Up / Down, Home / End, Delete back to 0 dB; Alt for this track alone
    fader.addEventListener('keydown', (e) => {
      const d = e.shiftKey ? 0.002 : 0.01;
      const vol = m().vol;
      const to = { ArrowUp: vol + d, ArrowRight: vol + d, ArrowDown: vol - d, ArrowLeft: vol - d, PageUp: vol + 0.05, PageDown: vol - 0.05, Home: 0, End: 1, Delete: 0.8, Backspace: 0.8 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      volUndo.burst();
      setVol(to, e.altKey || to === 0.8);
    });

    const meter = h('canvas', { class: 'mx-meter', 'data-hint': 'Level with peak hold — a red top means it clipped; click to reset' });

    // the whole scale | fader | meter column takes the wheel, so it never scrolls the mixer by accident
    const faderWrap = h('div', { class: 'mx-fader-wrap' }, scale, fader, h('div', { class: 'mx-meter-box' }, meter));
    faderWrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      volUndo.burst();
      setVol(m().vol - Math.sign(e.deltaY) * 0.02, e.altKey);
    }, { passive: false });

    const muteBtn = h('button', { class: 'mx-btn mute', 'data-hint': 'Mute' }, 'M');
    const soloBtn = h('button', { class: 'mx-btn solo', 'data-hint': 'Solo' }, 'S');
    const flag = (key, e) => {
      store.checkpoint();
      setGroupFlag(mixer(), i, key, !m()[key], { alone: e.altKey });
      store.emit('mixer');
    };
    muteBtn.addEventListener('click', (e) => flag('mute', e));
    soloBtn.addEventListener('click', (e) => flag('solo', e));

    const el = h('div', { class: `mx-strip${i === 0 ? ' master' : ''}`, dataset: { track: i } },
      name, label, pan, h('div', { class: 'mx-btns' }, muteBtn, soloBtn),
      faderWrap, db);
    el.addEventListener('pointerdown', (e) => { if (e.button === 0 && store.project.selected.mixer !== i) select(i); });

    const s = {
      i, el, meter, ctx: null, mh: 0, dpr: 0, active: false, onScreen: !onScreen || i === 0,
      ...meterState(), frame: new Array(METER_FRAME).fill(NaN), shown: {},
    };
    meter.addEventListener('click', (e) => {
      e.stopPropagation();
      s.clip = false;
      s.hold = [0, 0];
      stepMeter(s, ZERO, performance.now());
      if (meterFrame(s, s.mh, s.meter.height, s.frame)) drawMeter(s);
    });

    // write only what changed: a fader drag emits 'mixer' every frame, and every strip hears it
    const shown = s.shown;
    s.refresh = (routedSet) => {
      const mm = m();
      if (shown.pan !== mm.pan) { shown.pan = mm.pan; pan.setValue(mm.pan); }
      if (shown.vol !== mm.vol) { shown.vol = mm.vol; showVol(mm.vol); }
      if (shown.mute !== mm.mute) { shown.mute = mm.mute; muteBtn.classList.toggle('on', !!mm.mute); el.classList.toggle('muted', !!mm.mute); }
      if (shown.solo !== mm.solo) { shown.solo = mm.solo; soloBtn.classList.toggle('on', !!mm.solo); }
      const active = routedSet.has(i);
      if (shown.active !== active) { shown.active = s.active = active; el.classList.toggle('routed', active); }
      const color = mm.color || 'transparent';
      if (shown.color !== color) { shown.color = color; label.style.setProperty('--tc', color); }
      if (shown.name !== mm.name) { shown.name = mm.name; label.textContent = mm.name; } // renamed by an agent, undo or a load
      const g = validGroup(mm.group) ? mm.group : 0;
      if (shown.group !== g) {
        shown.group = g;
        el.classList.toggle('grouped', !!g);
        el.style.setProperty('--group', g ? GROUP_COLORS[g - 1] : 'transparent');
        name.dataset.group = g ? `G${g}` : '';
      }
    };
    s.refresh(routed);
    return s;
  }

  // ------------------------------------------------------------------ building
  let opened = false; // strips exist only once the mixer has been opened
  let restJob = 0;
  function buildUpTo(n) {
    n = Math.min(n, MIXER_TRACKS);
    if (strips.length >= n) return;
    const routed = fed();
    while (strips.length < n) {
      const i = strips.length;
      const s = buildStrip(i, routed);
      if (i === shownSel) s.el.classList.add('selected');
      strips.push(s);
      if (i === 0) masterHolder.append(s.el);
      else { stripsEl.append(s.el); onScreen?.observe(s.el); }
    }
    scheduleSize();
  }
  function buildRest(deadline) {
    restJob = 0;
    do buildUpTo(strips.length + STRIP_BATCH);
    while (strips.length < MIXER_TRACKS && deadline?.timeRemaining?.() > 4);
    if (strips.length < MIXER_TRACKS) restJob = idle(buildRest);
  }
  function open() {
    if (!opened) {
      opened = true;
      buildUpTo(Math.max(FIRST_STRIPS, store.project.selected.mixer + 1));
      if (strips.length < MIXER_TRACKS && !restJob) restJob = idle(buildRest);
    }
    if (stale) refreshAll();
    showSelection();
    revealSelection();
    sizeMeters();
    for (const s of strips) s.frame.fill(NaN);
  }

  // ------------------------------------------------------------------ refresh
  let stale = false;
  function refreshAll() {
    if (!win.visible) { stale = true; showSelection(); return; }
    stale = false;
    const routed = fed();
    for (const s of strips) s.refresh(routed);
    showSelection();
  }
  // channel and playlist edits only change which strips are lit: at most once a frame
  let routeRaf = 0;
  const scheduleRefresh = () => { if (!routeRaf) routeRaf = requestAnimationFrame(() => { routeRaf = 0; refreshAll(); }); };

  // ------------------------------------------------------------------ selection
  let shownSel = -1;
  let shownTitle = '';
  function select(i) {
    const changed = store.project.selected.mixer !== i;
    store.project.selected.mixer = i;
    showSelection();
    if (changed) store.emit('mixerSelection');
  }
  function revealSelection() {
    if (win.visible && shownSel > 0) strips[shownSel]?.el.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }
  function showSelection() {
    const i = store.project.selected.mixer;
    const title = `Mixer — ${mixer()[i]?.name ?? ''}`;
    if (title !== shownTitle) { shownTitle = title; win.setTitle(title); }
    if (shownSel !== i) {
      strips[shownSel]?.el.classList.remove('selected');
      shownSel = i;
      if (opened) buildUpTo(i + 1);
      strips[i]?.el.classList.add('selected');
      revealSelection();
    }
    syncFx();
  }

  // ------------------------------------------------------------------ FX rack
  // the effect being edited lives in its own window (src/ui/fxwindow.js)
  const openFx = () => app.effectWindow?.current();
  let fxShown = null; // { track, key, sendKnobs }: what the panel shows, so it is rebuilt only when that changes
  let fxHooked = false;
  function fxKey(i, track) {
    const ed = openFx();
    const editing = ed && app.effectWindow.win.visible && ed.track === i ? ed.slot : -1;
    const fx = track.fx.map((f) => (f ? `${f.type}${f.on ? '+' : '-'}` : '')).join(',');
    const sends = Object.keys(track.sends).map((d) => `${d}:${mixer()[d]?.name}`).join(',');
    return `${i}|${track.name}|${track.master !== false}|${editing}|${fx}|${sends}`;
  }
  /** Bring the FX panel up to date: rebuilt when its slots, sends or names change, send levels updated in place. */
  function syncFx() {
    if (!win.visible) { fxShown = null; return; }
    if (!fxHooked && app.effectWindow?.win) {
      // the effect window opening or closing moves the highlight on the slot being edited
      fxHooked = true;
      app.effectWindow.win.on('show', syncFx);
      app.effectWindow.win.on('hide', syncFx);
    }
    const i = store.project.selected.mixer;
    const track = mixer()[i];
    const key = fxKey(i, track);
    if (fxShown && fxShown.track === track && fxShown.key === key) {
      for (const [d, knob] of fxShown.sendKnobs) if (track.sends[d] != null && knob.value !== track.sends[d]) knob.setValue(track.sends[d]);
      return;
    }
    fxShown = { track, key, sendKnobs: new Map() };
    renderFx(i, track, fxShown.sendKnobs);
  }

  function renderFx(i, track, sendKnobs) {
    const tr = () => mixer()[i]; // actions run later, maybe after an undo replaced `track`
    const setSlot = (k, type) => { store.checkpoint(); store.replaceEffect(i, k, { type, params: defaultEffectParams(type), on: true }); engine.syncFx(i); store.emit('mixer'); };
    fxPanel.replaceChildren(h('div', { class: 'mx-fx-title' }, track.name, h('span', {}, 'Effects')));
    const list = h('div', { class: 'mx-slots' });
    const firstEmpty = track.fx.findIndex((f) => !f);
    let dragged = null;
    track.fx.forEach((slot, k) => {
      const name = slot ? EFFECT_DEFS[slot.type]?.name ?? slot.type : 'Add effect';
      const led = h('button', { class: `led${slot?.on ? ' on' : ''}`, 'aria-pressed': String(!!slot?.on), 'aria-label': `Enable ${name}`, 'data-hint': 'Enable / bypass effect' });
      led.addEventListener('click', (e) => {
        e.stopPropagation();
        const cur = tr().fx[k];
        if (!cur) return;
        store.checkpoint();
        cur.on = !cur.on;
        engine.syncFx(i);
        store.emit('mixer'); // the effect window's power button follows
      });
      const editing = slot && openFx()?.track === i && openFx()?.slot === k && app.effectWindow.win.visible;
      const button = h('button', {
        class: 'mx-slot-edit', draggable: !!slot, 'aria-label': `Slot ${k + 1}, ${name}`,
        'data-hint': slot ? 'Open effect · drag or use Alt+↑/↓ to swap slots · right-click for options' : 'Add an effect here or drag one from the browser',
      }, h('span', { class: 'mx-slot-number' }, String(k + 1).padStart(2, '0')),
      h('span', { class: 'mx-slot-name' }, slot || k === firstEmpty ? name : ''), !slot && icon('plus'));
      const row = h('div', { class: `mx-slot${slot ? ' filled' : ''}${editing ? ' open' : ''}` }, button, slot && led);
      const swap = (from, to) => {
        if (from === to || !tr().fx[from] || to < 0 || to >= tr().fx.length) return;
        moveSlot(i, from, to - from);
        fxPanel.querySelectorAll('.mx-slot-edit')[to]?.focus({ preventScroll: true });
      };
      if (slot) {
        button.addEventListener('keydown', (e) => {
          if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault(); e.stopPropagation();
          swap(k, k + (e.key === 'ArrowUp' ? -1 : 1));
        });
        button.addEventListener('dragstart', (e) => {
          dragged = k;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/openstudio-slot', String(k));
        });
        button.addEventListener('dragend', () => { dragged = null; });
      }
      row.addEventListener('dragover', (e) => {
        if (dragged === k || (dragged === null && (slot || !e.dataTransfer.types.includes('text/openstudio-effect')))) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = dragged === null ? 'copy' : 'move';
        row.classList.add('drop');
      });
      row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop'); });
      row.addEventListener('drop', (e) => {
        row.classList.remove('drop');
        const type = e.dataTransfer.getData('text/openstudio-effect');
        if (dragged === null && (tr().fx[k] || !Object.hasOwn(EFFECT_DEFS, type))) return;
        e.preventDefault(); e.stopPropagation();
        if (dragged === null) setSlot(k, type);
        else swap(dragged, k);
      });
      row.addEventListener('click', () => {
        if (!slot) {
          const r = row.getBoundingClientRect();
          showMenu(effectMenu((type, def) => ({
            label: def.name,
            action: () => { setSlot(k, type); app.actions.openEffect(i, k); syncFx(); },
          })), r.left, r.bottom);
        } else if (editing) app.effectWindow.win.hide();
        else { app.actions.openEffect(i, k); syncFx(); }
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu([
          ...(slot ? [
            { label: 'Open editor', action: () => { app.actions.openEffect(i, k); syncFx(); } },
            { label: 'Remove effect', action: () => { store.checkpoint(); store.replaceEffect(i, k, null); engine.syncFx(i); store.emit('mixer'); } },
            { label: 'Move up', disabled: k === 0, action: () => moveSlot(i, k, -1) },
            { label: 'Move down', disabled: k === track.fx.length - 1, action: () => moveSlot(i, k, 1) },
            { separator: true },
          ] : []),
          { label: slot ? 'Replace with' : 'Add', submenu: effectMenu((type, def) => ({ label: def.name, action: () => setSlot(k, type) })) },
        ], e.clientX, e.clientY);
      });
      list.append(row);
    });
    fxPanel.append(list, sendsBlock(i, track, tr, sendKnobs));
  }

  /** Swap an effect slot with its neighbour (automation targets follow the effect). */
  function moveSlot(i, k, dir) {
    const fx = mixer()[i].fx;
    const j = k + dir;
    if (j < 0 || j >= fx.length) return;
    store.checkpoint();
    store.swapEffectSlots(i, k, j);
    // the engine keys live effects by slot, so rebuild them in their new positions
    fxShown = null;
    engine.resetFx(i);
    const ed = openFx();
    if (ed?.track === i && (ed.slot === k || ed.slot === j)) app.actions.openEffect(i, ed.slot === k ? j : k);
    store.emit('mixer');
  }

  function sendsBlock(i, track, tr, sendKnobs) {
    const box = h('div', { class: 'mx-sends' }, h('div', { class: 'mx-sub' }, i === 0 ? 'Output' : 'Sends'));
    if (i === 0) { box.append(h('div', { class: 'mx-send-note' }, 'Stereo out')); return box; }
    // like FL, an insert can be taken off the master (e.g. when it only feeds a bus through a send)
    const toMaster = track.master !== false;
    const masterBtn = h('button', { class: `mx-route${toMaster ? ' on' : ''}`, 'data-hint': toMaster ? 'Click to stop sending this track to the master' : 'Click to send this track to the master' }, toMaster ? 'On' : 'Off');
    masterBtn.addEventListener('click', () => {
      store.checkpoint();
      if (tr().master === false) delete tr().master; else tr().master = false;
      store.emit('mixer');
    });
    box.append(h('div', { class: 'mx-send' }, h('span', { class: 'mx-send-name' }, '→ Master'), masterBtn));
    for (const [dest, level] of Object.entries(track.sends)) {
      const d = Number(dest);
      const sendUndo = undoGate(store);
      const knob = createKnob({
        value: level, min: 0, max: 1, def: 0.8, size: 22, target: { kind: 'send', track: i, to: d }, label: 'Send level', fmt: (v) => `${fmtDb(faderToGain(v))} dB`,
        onStart: () => sendUndo.arm(),
        onChange: (v) => {
          if (tr().sends[d] == null) return; // removed meanwhile
          sendUndo.commit();
          tr().sends[d] = v;
          store.emit('mixer');
        },
      });
      sendKnobs.set(d, knob);
      const remove = h('button', { class: 'mx-send-x', 'data-hint': 'Remove send' }, icon('close'));
      remove.addEventListener('click', () => { store.checkpoint(); store.setSend(i, d, null); store.emit('mixer'); });
      box.append(h('div', { class: 'mx-send' }, h('span', { class: 'mx-send-name' }, `→ ${mixer()[d]?.name ?? d}`), knob, remove));
    }
    const add = h('button', { class: 'btn mx-send-add' }, icon('plus'), 'Add send');
    add.addEventListener('click', () => {
      const r = add.getBoundingClientRect();
      const items = [];
      for (let d = 1; d < MIXER_TRACKS; d++) {
        if (tr().sends[d] != null || store.wouldCycle(i, d)) continue;
        items.push({ d, label: mixer()[d].name, action: () => { store.checkpoint(); tr().sends[d] = 0.8; store.emit('mixer'); } });
      }
      showMenu(items.length ? sendMenu(items) : [{ label: 'No available destinations', disabled: true }], r.left, r.bottom);
    });
    box.append(add);
    return box;
  }

  // ------------------------------------------------------------------ meters
  // The canvases stretch with the window, so match their backing store to the laid-out size. Read every height first,
  // then write: interleaving the two would force a layout per strip.
  let sizeRaf = 0;
  const scheduleSize = () => { if (!sizeRaf) sizeRaf = requestAnimationFrame(() => { sizeRaf = 0; sizeMeters(); }); };
  function sizeMeters() {
    if (!win.visible) return;
    const dpr = window.devicePixelRatio || 1;
    const heights = strips.map((s) => s.meter.clientHeight);
    strips.forEach((s, k) => {
      const hh = heights[k];
      if (!hh || (s.mh === hh && s.dpr === dpr)) return;
      s.mh = hh;
      s.dpr = dpr;
      s.meter.width = Math.round(METER_W * dpr);
      s.meter.height = Math.round(hh * dpr);
      s.ctx ||= s.meter.getContext('2d');
      s.frame.fill(NaN);
      meterFrame(s, s.mh, s.meter.height, s.frame);
      drawMeter(s);
    });
  }

  // The meter's background and its fully lit bars are drawn once per size and theme, shared by every strip; a frame
  // then copies the lit part of each bar over the background instead of painting gradients and scanlines again.
  const layers = new Map();
  appearance.on('change', () => {
    layers.clear();
    for (const s of strips) { s.frame.fill(NaN); if (s.ctx && meterFrame(s, s.mh, s.meter.height, s.frame)) drawMeter(s); }
  });
  function meterLayers(cssH, dpr, devW, devH) {
    const key = `${cssH}@${dpr}`;
    let l = layers.get(key);
    if (l) return l;
    if (layers.size >= 4) layers.delete(layers.keys().next().value); // resizing the window passes through many heights
    const bw = (METER_W - 3) / 2;
    const make = (lit) => {
      const c = document.createElement('canvas');
      c.width = devW;
      c.height = devH;
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = T.meterBg;
      ctx.fillRect(0, 0, METER_W, cssH);
      for (let b = 0; b < 2; b++) {
        const x = 1 + b * (bw + 1);
        if (lit) {
          const grad = ctx.createLinearGradient(0, cssH, 0, 0);
          grad.addColorStop(0, T.meter1); grad.addColorStop(0.65, T.meter2); grad.addColorStop(0.88, T.meter3); grad.addColorStop(1, T.meter4);
          ctx.fillStyle = grad;
          ctx.fillRect(x, 0, bw, cssH);
        }
        ctx.fillStyle = 'rgba(0,0,0,.35)';
        for (let y = 0; y < cssH; y += 3) ctx.fillRect(x, y, bw, 1);
      }
      return c;
    };
    // each bar's columns in device pixels; neighbours never share one
    const cols = [0, 1].map((b) => {
      const x0 = Math.floor((1 + b * (bw + 1)) * dpr);
      return [x0, Math.ceil((1 + b * (bw + 1) + bw) * dpr) - x0];
    });
    l = { bg: make(false), lit: make(true), cols, bw };
    layers.set(key, l);
    return l;
  }

  function drawMeter(s) {
    const ctx = s.ctx;
    if (!ctx || !s.mh) return;
    const dpr = s.dpr;
    const W = s.meter.width;
    const H = s.meter.height;
    const { bg, lit, cols, bw } = meterLayers(s.mh, dpr, W, H);
    const f = s.frame;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bg, 0, 0);
    for (let c = 0; c < 2; c++) {
      const [x, w] = cols[c];
      const litH = f[c];
      if (litH > 0) ctx.drawImage(lit, x, H - litH, w, litH, x, H - litH, w, litH);
      if (f[2 + c] >= 0) {
        ctx.fillStyle = f[4 + c] ? T.meter4 : T.text;
        ctx.fillRect((1 + c * (bw + 1)) * dpr, f[2 + c] * dpr, bw * dpr, 2 * dpr);
      }
    }
    // clip indicator: latched until the meter is clicked
    if (f[6]) { ctx.fillStyle = T.meter4; ctx.fillRect(0, 0, W, 4 * dpr); }
  }

  let tick = 0;
  function update() {
    if (!win.visible || !strips.length) return;
    tick++;
    const now = performance.now();
    const sel = store.project.selected.mixer;
    const monitor = app.recorder?.monitorTrack;
    for (const s of strips) {
      const live = s.active || s.i === sel || s.i === monitor;
      if (!s.onScreen || !s.mh) {
        // out of view: no drawing, and the levels are read every other frame, enough to latch peaks and clips
        if (live && (tick + s.i) & 1) stepMeter(s, engine.readLevels(s.i), now);
        continue;
      }
      if (live) stepMeter(s, engine.readLevels(s.i), now);
      else {
        // nothing feeds it: drop the bars, let the hold fall, and stop once the canvas shows nothing
        if (meterQuiet(s) && s.frame[0] === 0 && s.frame[1] === 0 && s.frame[2] === -1 && s.frame[3] === -1) continue;
        s.level[0] = s.level[1] = 0;
        stepMeter(s, ZERO, now);
      }
      if (meterFrame(s, s.mh, s.meter.height, s.frame)) drawMeter(s);
    }
  }

  // ------------------------------------------------------------------ wiring
  store.on('project', (e) => {
    // a different project: forget meter peaks and clips (an undo keeps them)
    if (!e?.history) for (const s of strips) { Object.assign(s, meterState()); s.frame.fill(NaN); }
    fxShown = null;
    refreshAll();
  });
  store.on('mixer', refreshAll);
  store.on('channels', scheduleRefresh);
  store.on('pads', scheduleRefresh);
  store.on('playlist', scheduleRefresh);
  store.on('mixerSelection', showSelection);
  win.on('show', open);
  win.on('resize', () => sizeMeters());
  if (win.visible) open(); // a saved layout may have opened it already
  else showSelection();

  return { win, update };
}
