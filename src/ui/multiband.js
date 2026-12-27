import { h, clamp } from '../util.js';
import { bands, bandName, bandKey, controls, separateBand } from '../audio/compression.js';
import { EFFECT_DEFS } from '../audio/effects.js';
import { spectrumView } from './spectrum.js';
import { bandGraph, colors } from './bandgraph.js';
import { holdToListen } from './effectlisten.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';

const meta = (key) => EFFECT_DEFS.multiband.params.find((m) => m.key === key);
const modes = { compress: 'Compress', bypass: 'Bypass', mute: 'Mute' };

export function multibandEditor(app, root, slot, live, knobFor, set, bypassed, initial) {
  const { store, engine } = app;
  const p = slot.params;
  let current = bands.includes(initial) ? initial : 'low', solo, source, layout;
  const active = () => root.contains(panel) && root.isConnected;
  const enabled = () => slot.on && !bypassed();
  const scope = { analyser: engine.ctx.createAnalyser(), params: { slope: 0 } };
  scope.analyser.fftSize = 8192;
  scope.analyser.smoothingTimeConstant = 0.75;
  const spectrum = spectrumView(engine, () => scope);
  spectrum.canvas.setAttribute('aria-label', 'Output spectrum and band crossovers');
  spectrum.canvas.dataset.hint = 'Drag a divider · Shift for fine control · Click a band to select it';
  spectrum.tools.classList.add('mb-tools');
  spectrum.tools.prepend(...['lowX', 'highX'].map((key) => knobFor(meta(key), 22)));
  const tabs = h('div', { class: 'mb-tabs', role: 'tablist', 'aria-label': 'Compressor bands' });
  const rows = bands.map((band, i) => {
    const name = bandName(band);
    const status = h('span', { class: 'mb-status' });
    const reading = h('span', { class: 'mb-db' });
    const fill = h('i');
    const button = h('button', {
      class: 'mb-tab', id: 'mb-' + band, role: 'tab', 'aria-controls': 'mb-panel',
      style: { '--band': colors[i] }, 'data-hint': 'Select ' + band + ' band · gain reduction in dB',
      onClick: () => select(band),
    }, h('span', { class: 'mb-name' }, name), status, h('span', { class: 'mb-meter' }, fill), reading);
    tabs.append(button);
    return { button, fill, status, reading };
  });
  tabs.addEventListener('keydown', (e) => {
    const i = bands.indexOf(current);
    const n = { ArrowLeft: (i + 2) % 3, ArrowRight: (i + 1) % 3, Home: 0, End: 2 }[e.key];
    if (n == null || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    select(bands[n]);
    rows[n].button.focus();
  });
  const label = h('span');
  const mode = h('button', { class: 'btn mb-mode', 'aria-haspopup': 'menu', onClick: () => {
    const key = current + 'Mode';
    showMenuBelow(mode, Object.entries(modes).map(([value, label]) => ({
      label, checked: p[key] === value, action: () => change(key, value),
    })));
  } }, label, icon('chevronDown'));
  const link = h('button', { class: 'btn mb-link', onClick: () => {
    if (!active()) return;
    const key = current + 'Linked';
    store.transaction(() => {
      if (p[key]) for (const [k, value] of Object.entries(separateBand(p, current))) set(k, value);
      set(key, !p[key]);
    });
  } });
  const listen = h('button', { class: 'btn eq-listen mb-listen', 'aria-pressed': 'false',
    'data-hint': 'Hold to hear just this band, including when muted' }, icon('speaker'), 'Listen');
  const bank = h('div', { class: 'mb-knobs' });
  const panel = h('div', { class: 'mb-panel', role: 'tabpanel', id: 'mb-panel' },
    h('div', { class: 'mb-mode-block' }, h('div', { class: 'mb-switches' }, mode, listen), link), bank, knobFor(meta('mix'), 36));
  root.append(spectrum.area, spectrum.tools, tabs, panel);
  const graph = bandGraph(store, spectrum, { current: () => current, params: p, state: () => live()?.params ?? p, set, change, select, meta });

  function select(band) {
    if (band === current) return;
    stop();
    current = band;
    sync();
  }
  function change(key, value) {
    if (!active() || p[key] === value) return;
    store.checkpoint();
    set(key, value);
  }
  function sync(key) {
    if (key && !/Mode$|Linked$/.test(key)) return;
    if (!enabled()) release();
    listen.disabled = !enabled();
    rows.forEach(({ button, status }, i) => {
      const band = bands[i], selected = band === current, state = p[band + 'Mode'];
      status.textContent = state === 'compress' ? p[band + 'Linked'] ? 'Linked' : 'Independent' : modes[state];
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    const linked = p[current + 'Linked'];
    const state = p[current + 'Mode'];
    label.textContent = modes[state];
    mode.setAttribute('aria-label', bandName(current) + ' band · ' + label.textContent);
    mode.dataset.hint = 'Bypass skips the compressor and gain · Mute removes the band from the wet signal';
    const targets = bands.filter((key) => p[key + 'Linked']).map(bandName);
    link.textContent = linked ? 'Linked controls' : 'Independent';
    link.dataset.hint = linked ? 'Editing ' + targets.join(' + ') + ' together · click to separate ' + current : 'Click to use shared settings for ' + current;
    link.setAttribute('aria-pressed', String(linked));
    link.setAttribute('aria-label', 'Link ' + current + ' band to shared dynamics');
    panel.setAttribute('aria-labelledby', 'mb-' + current);
    panel.style.setProperty('--band', colors[bands.indexOf(current)]);
    const next = current + linked;
    if (next !== layout) {
      layout = next;
      const settings = controls.map(({ key }) => knobFor(meta(linked ? key : bandKey(current, key)), 36));
      bank.replaceChildren(...settings, knobFor(meta(current), 36));
    }
  }

  function audition() {
    if (!active() || !enabled() || !live()?.audition) return false;
    solo = live();
    solo.audition(current);
    listen.setAttribute('aria-pressed', 'true');
    return true;
  }
  function release() {
    if (!solo) return;
    solo.audition(null);
    solo = null;
    listen.setAttribute('aria-pressed', 'false');
  }
  function attach(next) {
    if (source === next) return;
    if (source) {
      try { source.disconnect(scope.analyser); } catch { /* slot removed */ }
    }
    source = next;
    source?.connect(scope.analyser);
  }
  function stop() { graph.stop(); release(); attach(null); }
  const unbind = holdToListen(listen, audition, release, stop);
  function dispose() { stop(); unbind(); spectrum.dispose(); }
  function update() {
    const fx = live();
    if (solo && solo !== fx) release();
    attach(enabled() ? fx?.output : null);
    for (let i = 0; i < rows.length; i++) {
      const { fill, reading } = rows[i], band = bands[i];
      const applied = enabled() && p[band + 'Mode'] === 'compress' && (!solo || band === current);
      const db = applied ? Math.min(0, fx?.dynamics[i].reduction || 0) : 0;
      const value = applied ? db.toFixed(1) + ' dB' : '—';
      if (reading.textContent !== value) {
        reading.textContent = value;
        fill.style.width = clamp(-db / 24, 0, 1) * 100 + '%';
      }
    }
    const message = solo ? 'Listening · ' + bandName(current) : graph.message();
    spectrum.draw(graph.draw, message, 'Drag a divider · Click a band');
  }
  sync();
  return { sync, update, stop, dispose, current: () => current };
}
