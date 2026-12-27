// One effect slot follows mixer moves, replacements and undo. Editors own
// their graph and transient audition state only while attached to this slot.
import { stripId, stripIndex } from '../mixerorder.js';
import { h, clamp } from '../util.js';
import { effectPrograms } from './effectpresets.js';
import { effectControl } from './effectcontrols.js';
import { dynamicsEditor } from './dynamics.js';
import { delayEditor } from './delay.js';
import { multibandEditor } from './multiband.js';
import { equalizerEditor } from './equalizer.js';
import { spectrumView } from './spectrum.js';
import { EFFECT_DEFS, defaultEffectParams } from '../audio/effects.js';

export function createEffectWindow(app) {
  const { store, wm, engine } = app;
  const win = wm.create({
    id: 'effect', title: 'Effect', icon: 'mixer', minW: 380, minH: 220,
    rect: (dw, dh) => ({ x: Math.max(20, dw / 2 - 330), y: Math.max(20, dh / 2 - 240), w: 660, h: 480 }),
    visible: false, restoreVisible: false,
  });

  let cur = null; // { track, slot, type }
  let displayed = null, power, trackLabel, bypass;
  let view, programs;
  const knobs = new Map(); // param key -> knob
  const root = h('div', { class: 'fxw-root' });
  win.body.append(root);

  const slotOf = () => (cur ? store.project.mixer[cur.track]?.fx[cur.slot] ?? null : null);
  const live = () => (cur ? engine.fxInstances.get(`${cur.track}:${cur.slot}`)?.fx ?? null : null);

  function setParam(key, v) {
    const slot = slotOf();
    if (!slot || slot !== displayed || slot.params[key] === v) return;
    slot.params[key] = v;
    engine.setEffectParam(cur.track, cur.slot, key, v);
    store.dirty = true;
    knobs.get(key)?.setValue(v);
    view?.sync?.(key);
    programs?.refresh();
    if (key === 'source') store.emit('mixer');
  }

  const knobFor = (meta, size = 42) => effectControl(app, cur, meta, size, setParam, knobs);

  function updateHeader(slot) {
    const track = store.project.mixer[cur.track];
    const name = EFFECT_DEFS[slot.type].name;
    const caption = `${track.name} · slot ${cur.slot + 1}`;
    if (trackLabel.textContent !== caption) {
      win.setTitle(`${track.name} — ${name}`);
      trackLabel.textContent = caption;
      trackLabel.title = caption;
    }
    if (power.getAttribute('aria-pressed') !== String(slot.on)) {
      power.setAttribute('aria-pressed', String(slot.on));
      power.classList.toggle('on', slot.on);
      power.textContent = slot.on ? 'On' : 'Off';
    }
    bypass.hidden = !track.bypass;
  }

  function render() {
    const band = displayed?.type === cur?.type ? view?.current?.() : undefined;
    view?.dispose();
    view = programs = null;
    knobs.clear();
    root.replaceChildren();
    const slot = displayed = slotOf();
    if (!slot) return;
    const def = EFFECT_DEFS[slot.type];
    power = h('button', { class: 'btn fxw-btn fxw-power', 'aria-label': 'Enable ' + def.name, 'data-hint': 'Enable or bypass this effect' });
    power.addEventListener('click', () => {
      if (slotOf() !== slot) return;
      store.checkpoint();
      slot.on = !slot.on;
      engine.syncFx(cur.track);
      store.emit('mixer');
    });
    const apply = (edit) => {
      if (slotOf() !== slot || !programs?.presets.isConnected) return false;
      view?.stop?.();
      store.transaction(() => {
        edit();
        engine.syncFx(cur.track);
        store.emit('mixer');
      });
      return true;
    };
    programs = effectPrograms(app, slot, apply);
    const reset = h('button', { class: 'btn fxw-btn fxw-reset', 'data-hint': 'Reset the active bank and keep the key input',
      onClick: () => apply(() => {
        for (const [k, v] of Object.entries(defaultEffectParams(slot.type))) if (k !== 'source') slot.params[k] = v;
      }),
    }, 'Reset');
    bypass = h('button', {
      class: 'btn fxw-btn fxw-bypass', 'data-hint': 'The entire chain is bypassed · click to enable it',
      onClick: () => {
        if (slotOf() !== slot) return;
        store.checkpoint();
        delete store.project.mixer[cur.track].bypass;
        store.emit('mixer');
      },
    }, 'Chain bypassed');
    trackLabel = h('span', { class: 'fxw-track' });
    root.append(h('div', { class: 'fxw-head' }, power, h('span', { class: 'fxw-name' }, def.name), trackLabel, bypass, programs.presets, programs.compare, reset));
    updateHeader(slot);

    if (def.view === 'eq' || def.view === 'multiband') {
      const editor = def.view === 'eq' ? equalizerEditor : multibandEditor;
      view = editor(app, root, slot, live, knobFor, setParam, () => !!store.project.mixer[cur.track]?.bypass, band);
    } else if (def.view === 'dynamics') {
      view = dynamicsEditor(app, root, slot, live, knobFor, setParam, () => !!store.project.mixer[cur.track]?.bypass);
    } else if (def.view === 'delay') {
      view = delayEditor(app, root, slot, live, knobFor, setParam);
    } else {
      if (def.view === 'spectrum') {
        const spectrum = spectrumView(engine, live);
        root.append(spectrum.area, spectrum.tools);
        view = { update: () => spectrum.draw(), dispose: spectrum.dispose };
      }
      root.append(h('div', { class: 'mx-fx-params fxw-knobs' }, def.params.map((m) => knobFor(m))));
    }
  }

  // Keep simple processors close to their faders. Respect manual
  // placement, maximized windows and the current tile layout.
  function fitEffect(type) {
    if (!win.autoPlace || win.maximized || wm.tiling) return;
    const def = EFFECT_DEFS[type];
    const units = def.params.reduce((n, p) => n + (p.type ? 2 : 1), 0);
    const large = def.view === 'eq' || def.view === 'multiband';
    const w = large ? 730 : def.view ? 660 : clamp(units * 98 + 22, 410, 710);
    const h = large ? 480 : def.view === 'dynamics' ? 450 : def.view ? 385 : units <= 7 ? 220 : 307;
    win.setRect(Math.round((wm.desktop.clientWidth - w) / 2), Math.round((wm.desktop.clientHeight - h) / 2), w, h);
    win.clampToDesktop();
  }

  function open(track, slot) {
    const s = store.project.mixer[track]?.fx[slot];
    if (!s) return;
    cur = { track, slot, type: s.type, strip: stripId(store.project, track) };
    fitEffect(s.type);
    win.show();
    render();
  }

  // keep up with undo / redo and with edits made elsewhere (agents, the mixer, automation)
  const resync = () => {
    if (!cur) return;
    const moved = displayed ? store.project.mixer[cur.track]?.fx.indexOf(displayed) : -1;
    if (moved >= 0 && moved !== cur.slot) { cur.slot = moved; render(); return; }
    const slot = slotOf();
    if (!slot) { clear(); return; }
    if (slot !== displayed || slot.type !== cur.type) {
      if (cur.type !== slot.type) fitEffect(slot.type);
      cur.type = slot.type;
      render();
      return;
    }
    updateHeader(slot);
    for (const [key, knob] of knobs) if (slot.params[key] !== undefined) knob.setValue(slot.params[key]);
    view?.sync?.();
    programs?.refresh();
  };
  // undo / redo keep the window on its slot; opening or creating a project closes it
  store.on('project', (e) => {
    if (!cur) return;
    if (!e?.history) { clear(); return; }
    cur.track = stripIndex(store.project, cur.strip);
    // Event handlers close over the slot object. History replaces it.
    if (slotOf()) { cur.type = slotOf().type; render(); }
    else resync();
  });
  store.on('mixer', resync);
  app.effectPresets.on('change', () => programs?.refresh(true));
  function clear() {
    view?.dispose();
    view = programs = cur = displayed = null;
    knobs.clear();
    root.replaceChildren();
    win.hide();
  }
  win.on('hide', () => view?.stop?.());
  win.on('collapse', () => view?.stop?.());

  function update() {
    if (win.visible && !win.collapsed && cur) view?.update();
  }

  return { win, open, update, current: () => cur };
}
