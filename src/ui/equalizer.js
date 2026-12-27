import { h } from '../util.js';
import { EFFECT_DEFS, defaultEffectParams } from '../audio/effects.js';
import { EQ_SLOPES, EQ_TYPES, hasGain, isCut } from '../audio/equalizer.js';
import { bandColors, eqGraph } from './eqgraph.js';
import { spectrumView, hzText } from './spectrum.js';
import { showMenu, showMenuBelow } from './menu.js';
import { icon } from './icons.js';

const keys = EFFECT_DEFS.peq.params;
const defaults = defaultEffectParams('peq');
const shapes = {
  highpass: 'M1 14C6 14 4 4 10 4H15', lowpass: 'M1 4H6C12 4 10 14 15 14',
  lowshelf: 'M1 4H5C9 4 7 11 11 11H15', highshelf: 'M1 11H5C9 11 7 4 11 4H15',
  peaking: 'M1 12C6 12 5 3 8 3S10 12 15 12',
  bandpass: 'M1 14C6 14 4 3 8 3S10 14 15 14',
  notch: 'M1 3C6 3 5 14 8 14S10 3 15 3',
};
function shapeIcon(type) {
  return h('span', { class: 'eq-shape', 'aria-hidden': 'true',
    html: `<svg viewBox="0 0 16 16"><path d="${shapes[type]}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>` });
}

export function equalizerEditor(app, root, slot, live, knobFor, set, bypassed, initial = 4) {
  const { store, engine } = app, { params: p } = slot;
  const spectrum = spectrumView(engine, live, true);
  let current = initial, solo;
  const active = () => root.contains(spectrum.area) && root.isConnected;
  const tabs = h('div', { class: 'eq-tabs', role: 'tablist', 'aria-label': 'Equalizer bands' });
  const buttons = bandColors.map((color, i) => {
    const n = i + 1;
    const frequency = h('span', { class: 'eq-hz' });
    const button = h('button', {
      role: 'tab', id: 'eq-band-' + n, 'aria-controls': 'eq-panel', class: 'eq-tab', style: { '--band': color },
      onClick: () => select(n),
      onContextmenu: (e) => { e.preventDefault(); select(n); showMenu(menu(n), e.clientX, e.clientY); },
    }, h('b', {}, n), frequency);
    tabs.append(button);
    return { button, frequency };
  });
  tabs.addEventListener('keydown', (e) => {
    const next = { ArrowLeft: (current + 5) % 7 + 1, ArrowRight: current % 7 + 1, Home: 1, End: 7 }[e.key];
    if (!next || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    select(next);
    buttons[next - 1].button.focus();
  });
  const enabled = h('button', { class: 'btn eq-enabled', 'data-hint': 'Bypass just this band', onClick: () => toggle(current) });
  const audition = h('button', { class: 'btn eq-listen', 'aria-pressed': 'false',
    'data-hint': 'Hold to isolate this frequency · Shift-drag on the graph to sweep without editing' }, icon('speaker'), 'Listen');
  const type = h('button', { class: 'btn eq-type', 'aria-haspopup': 'menu',
    onClick: () => showMenuBelow(type, options(current)) });
  const gain = h('div', { class: 'eq-middle' });
  const slope = h('button', { class: 'dd eq-slope', 'aria-haspopup': 'menu',
    onClick: () => showMenuBelow(slope, orders(current)) });
  const bank = h('div', { class: 'eq-bank' });
  const panel = h('div', { class: 'eq-panel', id: 'eq-panel', role: 'tabpanel' },
    h('div', { class: 'eq-mode' }, type, h('div', { class: 'eq-switches' }, enabled, audition)),
    bank, h('div', { class: 'eq-master' }, knobFor(keys.find((m) => m.key === 'out'), 38)));
  root.append(spectrum.area, spectrum.tools, tabs, panel);
  const graph = eqGraph(store, spectrum, live, { current: () => current, params: p, reset, select, set, listen, release, menu });
  function select(n) {
    if (current === n) return;
    stop();
    current = n;
    build();
    sync();
  }
  function change(key, value) {
    if (!active() || p[key] === value) return;
    store.checkpoint();
    set(key, value);
  }
  function toggle(n) { change('enabled' + n, !p['enabled' + n]); }
  function reset(n) {
    if (!active()) return;
    store.transaction(() => {
      for (const { key, band } of keys) if (band === n - 1 && p[key] !== defaults[key]) set(key, defaults[key]);
    });
  }
  function options(n) {
    return Object.entries(EQ_TYPES).map(([value, label]) => ({
      label, checked: p['type' + n] === value, action: () => change('type' + n, value),
    }));
  }
  function orders(n) {
    return EQ_SLOPES.map((value) => ({
      label: value, checked: p['slope' + n] === value, action: () => change('slope' + n, value),
    }));
  }
  function menu(n) {
    return [
      { label: 'Band ' + n + ' enabled', checked: p['enabled' + n], action: () => toggle(n) },
      { label: 'Filter shape', submenu: options(n) },
      ...(isCut(p['type' + n]) ? [{ label: 'Cut slope', submenu: orders(n) }] : []),
      { label: 'Reset band', action: () => reset(n) },
    ];
  }
  let gainControl;
  function build() {
    const knob = (prefix, short) => knobFor({ ...keys.find((m) => m.key === prefix + current), short }, 38);
    gainControl = knob('g', 'Gain');
    bank.replaceChildren(knob('f', 'Frequency'), gain, knob('q', 'Q'));
    panel.setAttribute('aria-labelledby', 'eq-band-' + current);
    panel.style.setProperty('--band', bandColors[current - 1]);
  }
  function sync(key) {
    // A graph gesture can emit two changes per pointer event. Only the
    // frequency label depends on a continuous control.
    if (key && !/^(f|type|enabled|slope)/.test(key)) return;
    buttons.forEach(({ button, frequency }, i) => {
      const n = i + 1;
      if (key && ![`f${n}`, `enabled${n}`, `type${n}`].includes(key)) return;
      const hz = hzText(p['f' + n]);
      const on = p['enabled' + n];
      const shape = EQ_TYPES[p['type' + n]];
      if (frequency.textContent !== hz) frequency.textContent = hz;
      if (!key) {
        button.tabIndex = n === current ? 0 : -1;
        button.setAttribute('aria-selected', String(n === current));
      }
      button.setAttribute('aria-label', 'Band ' + n + ' · ' + shape + ' · ' + hz + (on ? '' : ' · Bypassed'));
      button.classList.toggle('off', !on);
      button.dataset.hint = button.getAttribute('aria-label') + ' · Right-click for options';
    });
    if (key && (key.startsWith('f') || !key.endsWith(current))) return;
    const on = p['enabled' + current], mode = p['type' + current];
    enabled.textContent = on ? 'On' : 'Off';
    enabled.setAttribute('aria-pressed', String(on));
    enabled.setAttribute('aria-label', 'Enable band ' + current);
    audition.disabled = !slot.on || !live()?.audition || bypassed();
    if (audition.disabled && solo) stop();
    if (type.dataset.mode !== mode || !gain.firstChild || hasGain(mode) && gain.firstChild !== gainControl) {
      type.dataset.mode = mode;
      type.replaceChildren(shapeIcon(mode), h('span', {}, EQ_TYPES[mode]), icon('chevronDown'));
      type.setAttribute('aria-label', 'Filter shape · ' + EQ_TYPES[mode]);
      if (hasGain(mode)) gain.replaceChildren(gainControl);
      else if (isCut(mode)) gain.replaceChildren(h('span', {}, 'Slope'), slope);
      else gain.replaceChildren(h('span', {}, mode === 'notch' ? 'Band cut' : 'Band pass'), shapeIcon(mode));
    }
    const order = p['slope' + current];
    slope.textContent = order;
    slope.setAttribute('aria-label', 'Cut slope · ' + order);
  }
  function listen(frequency, q) {
    if (audition.disabled || !active()) return false;
    const fx = live();
    if (!fx?.audition) return false;
    const values = fx.params;
    const at = frequency ?? values['f' + current], width = q ?? values['q' + current];
    if (solo && solo.fx !== fx) release();
    fx.audition({ frequency: at, q: width });
    solo = { fx, at, width };
    audition.setAttribute('aria-pressed', 'true');
    return true;
  }
  function release() {
    if (!solo) return;
    solo.fx.audition(null);
    solo = null;
    audition.setAttribute('aria-pressed', 'false');
  }
  function stop() { graph.stop(); release(); }
  audition.addEventListener('pointerdown', (e) => {
    if (!e.button && !solo && listen()) audition.setPointerCapture(e.pointerId);
  });
  for (const event of ['pointerup', 'lostpointercapture', 'pointercancel', 'blur']) audition.addEventListener(event, release);
  function key(e) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'keyup') release();
    else if (!e.repeat) listen();
  }
  audition.addEventListener('keydown', key);
  audition.addEventListener('keyup', key);
  function shiftUp(e) {
    if (e.key === 'Shift' && graph.sweeping()) stop();
  }
  function hide() { if (document.hidden) stop(); }
  window.addEventListener('blur', stop);
  window.addEventListener('keyup', shiftUp, true);
  document.addEventListener('visibilitychange', hide);
  function dispose() {
    stop();
    spectrum.dispose();
    window.removeEventListener('blur', stop);
    window.removeEventListener('keyup', shiftUp, true);
    document.removeEventListener('visibilitychange', hide);
  }
  function update() {
    if (solo && solo.fx !== live()) stop();
    const message = solo ? 'Listening · ' + hzText(solo.at) + ' · Q ' + solo.width.toFixed(2) : graph.readout();
    spectrum.draw(graph.draw, message);
  }
  build();
  sync();
  return { sync, update, stop, dispose, current: () => current };
}
