import { h } from '../util.js';
import { effectLatency } from '../audio/latency.js';
import { EFFECT_DEFS } from '../audio/effects.js';
import { dynamicsMeter } from './dynamicsmeter.js';
import { dynamicsGraph } from './dynamicsgraph.js';
import { icon } from './icons.js';

const legends = {
  input: ['In', 'Stereo input peak before gain'],
  output: ['Out', 'Stereo output peak before the slot blend'],
  reduction: ['Reduction', 'Gain reduction in the compressor, before makeup or soft clipping'],
};
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };
const db = (value) => value > -100 ? (value > 0 ? '+' : '') + value.toFixed(1) + ' dB' : '−∞ dB';

export function dynamicsEditor(app, root, slot, live, knobFor, set, bypassed) {
  const limiter = slot.type === 'limiter';
  const params = EFFECT_DEFS[slot.type].params;
  const target = params.find((m) => m.key === (limiter ? 'ceiling' : 'threshold'));
  const state = () => live()?.params ?? slot.params;
  const meter = dynamicsMeter();
  const canvas = h('canvas', { class: 'fxw-graph dyn-graph', role: 'img' });
  const graph = dynamicsGraph(canvas, app.store, slot.type, target, state, set);
  let curve = false, frozen = false;
  const visible = { input: true, output: true, reduction: true };
  const readings = {};
  const levels = Object.entries(legends).map(([key, [label, hint]]) => {
    const value = readings[key] = h('span', { class: 'dyn-value' });
    const button = h('button', {
      class: 'dyn-level dyn-' + key, 'aria-pressed': 'true',
      'data-hint': hint + ' · show or hide this trace',
      onClick() {
        visible[key] = !visible[key];
        button.setAttribute('aria-pressed', String(visible[key]));
      },
    }, h('span', { class: 'dyn-label' }, label), value);
    return button;
  });
  const history = h('button', { class: 'btn dyn-history', onClick: () => view(false) }, 'History');
  const transfer = h('button', { class: 'btn dyn-transfer', onClick: () => view(true) }, 'Curve');
  const freeze = h('button', {
    class: 'btn dyn-freeze', 'aria-pressed': 'false', 'data-hint': 'Freeze the signal readings while playback continues',
    onClick: () => {
      frozen = !frozen;
      freeze.setAttribute('aria-pressed', String(frozen));
      freeze.classList.toggle('on', frozen);
      if (!frozen) meter.history.length = 0;
    },
  }, icon('pause'), 'Freeze');
  const note = h('span', { class: 'spec-readout' });
  const area = h('div', { class: 'fxw-graph-wrap dyn-screen' }, canvas);
  const bar = h('div', { class: 'spec-tools dyn-tools' }, h('div', { class: 'dyn-views' }, history, transfer), note, freeze);
  const controls = h('div', { class: 'dyn-knobs' }, params.map((m) => knobFor(m, 39)));
  if (limiter) controls.querySelector('[data-param=softness]').dataset.hint = 'How far below the ceiling the soft clip starts · 0% for a hard cutoff';
  root.append(h('div', { class: 'dyn-levels' }, levels), area, bar, controls);

  function view(next) {
    curve = next;
    for (const btn of [history, transfer]) {
      const active = curve === (btn === transfer);
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('on', active);
    }
    for (const el of levels) el.disabled = curve;
    canvas.style.cursor = curve ? 'ew-resize' : 'ns-resize';
    canvas.setAttribute('aria-label', curve ? 'Input versus steady output level in dB' : 'Six seconds of input, output and gain reduction in dB');
    canvas.dataset.hint = 'Drag to adjust ' + target.label.toLowerCase() + ' · Shift for fine control · double-click to reset';
  }
  function update() {
    const fx = slot.on && !bypassed() ? live() : null;
    meter.read(fx, frozen, effectLatency(slot.type, app.engine.profile));
    const cursor = graph.draw(meter.history, curve, visible);
    const last = cursor?.sample ?? meter.history.at(-1);
    for (const [key, el] of Object.entries(readings)) text(el, !fx || !last ? '—' : db(last[key]));
    let hint = curve ? 'Input → output · Drag left or right' : 'Drag up or down to set ' + target.label.toLowerCase();
    if (typeof cursor === 'string') hint = cursor;
    else if (cursor) hint = cursor.age.toFixed(2) + ' s ago';
    if (!fx) hint = 'Bypassed';
    text(note, hint);
  }
  function stop() { graph.stop(); meter.stop(); }
  view(false);
  return { update, stop, dispose: stop };
}
