import { clamp, h } from '../util.js';
import { icon } from './icons.js';

const LANES = {
  v: { name: 'Velocity', min: 0.02, max: 1, def: 0.78 },
  pan: { name: 'Pan', min: -1, max: 1, def: 0 },
  fine: { name: 'Fine pitch', min: -120, max: 120, def: 0 },
  mx: { name: 'Mod X', min: -1, max: 1, def: 0 },
  my: { name: 'Mod Y', min: -1, max: 1, def: 0 },
};

// Each column controls every note starting in that step, including chords and off-grid hits.
// Skipped columns in a fast drag follow the line between the two pointer samples.
export function paintGraph(buckets, key, from, to, beforeChange) {
  const { min, max, def } = LANES[key];
  const scale = key === 'fine' ? 1 : 100;
  let changed = false;
  for (let i = Math.min(from.step, to.step); i <= Math.max(from.step, to.step); i++) {
    const t = from.step === to.step ? 1 : (i - from.step) / (to.step - from.step);
    const value = clamp(Math.round((from.value + t * (to.value - from.value)) * scale) / scale, min, max);
    for (const note of buckets.get(i) || []) {
      if ((note[key] ?? def) === value) continue;
      if (!changed) beforeChange();
      changed = true;
      if (key !== 'v' && value === 0) delete note[key];
      else note[key] = value;
    }
  }
  return changed;
}

export function installStepGraph(store, win, scroll, footer, viewport) {
  const toggle = h('button', { class: 'cr-graph-toggle', 'aria-pressed': 'false', 'data-hint': 'Edit step velocity, pan, fine pitch and modulation' }, icon('graph'), 'Graph');
  win.titleExtra.prepend(toggle);
  const name = h('span', { class: 'cr-graph-name' });
  const select = h('select', { 'aria-label': 'Step property' }, Object.entries(LANES).map(([key, lane]) => h('option', { value: key }, lane.name)));
  const readout = h('span', { class: 'cr-graph-value' });
  const bars = h('div', { class: 'cr-pads cr-bars' });
  const graph = h('div', { class: 'cr-graph', hidden: true },
    h('div', { class: 'cr-left' }, name, select, readout), bars);
  scroll.insertBefore(graph, footer);
  let drag = null, buckets = new Map(), layout = '';
  const drawBar = (i, notes) => {
    const key = select.value;
    const lane = LANES[key];
    const el = bars.children[i - viewport().first];
    if (!el) return;
    el.classList.toggle('empty', !notes?.length);
    if (!notes?.length) return;
    const value = notes[0][key] ?? lane.def;
    const fraction = (value - lane.min) / (lane.max - lane.min);
    const origin = lane.min < 0 ? 0.5 : 0;
    el.style.setProperty('--bar-bottom', `${100 * Math.min(fraction, origin)}%`);
    el.style.setProperty('--bar-height', `${100 * Math.abs(fraction - origin)}%`);
  };
  function refresh() {
    if (graph.hidden || drag) return;
    const channel = store.selectedChannel;
    const pattern = store.currentPattern;
    const { first, end, group } = viewport();
    if (layout !== `${first}:${end}:${group}`) {
      const fragment = document.createDocumentFragment();
      for (let i = first; i < end; i++) fragment.append(h('div', { class: `cr-bar empty${i && i % group === 0 ? ' gap' : ''}`, dataset: { step: i } }));
      bars.replaceChildren(fragment);
      layout = `${first}:${end}:${group}`;
    }
    name.textContent = channel?.name ?? 'No channel';
    graph.style.setProperty('--ch-color', channel?.color ?? 'var(--accent)');
    bars.classList.toggle('bipolar', LANES[select.value].min < 0);
    for (const i of buckets.keys()) drawBar(i, null);
    buckets = new Map();
    for (const n of pattern.notes[channel?.id] || []) {
      const i = Math.floor(n.s + 1e-6);
      if (i < first || i >= end) continue;
      if (!buckets.has(i)) buckets.set(i, []);
      buckets.get(i).push(n);
    }
    for (const [i, notes] of buckets) drawBar(i, notes);
    readout.textContent = buckets.size ? 'Drag to edit' : 'Add a step';
  }

  function paint(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const r = bars.getBoundingClientRect();
    const col = document.elementFromPoint(e.clientX, clamp(e.clientY, r.top + 1, r.bottom - 1))?.closest('.cr-bar');
    if (!col || !bars.contains(col)) return;
    const key = select.value, lane = LANES[key];
    const step = Number(col.dataset.step);
    const value = drag.reset ? lane.def : lane.min + clamp((r.bottom - e.clientY) / r.height, 0, 1) * (lane.max - lane.min);
    const point = { step, value };
    const from = drag.last ?? point;
    if (paintGraph(buckets, key, from, point, () => {
      if (!drag.changed) store.checkpoint();
      drag.changed = true;
    })) {
      for (let i = Math.min(step, from.step); i <= Math.max(step, from.step); i++) drawBar(i, buckets.get(i));
      store.emit('notes');
    }
    drag.last = point;
    readout.textContent = key === 'fine' ? `${Math.round(value)} ct` : `${Math.round(value * 100)}%`;
  }
  bars.addEventListener('pointerdown', (e) => {
    if (drag || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    bars.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, reset: e.button === 2 };
    paint(e);
  });
  bars.addEventListener('pointermove', paint);
  bars.addEventListener('contextmenu', (e) => e.preventDefault());
  const end = () => { drag = null; refresh(); };
  bars.addEventListener('lostpointercapture', end);
  select.addEventListener('change', end);
  select.addEventListener('keydown', (e) => e.stopPropagation());
  for (const event of ['selection', 'channels']) store.on(event, end);
  for (const event of ['project', 'patterns']) store.on(event, () => { drag = null; });
  toggle.addEventListener('click', () => {
    graph.hidden = !graph.hidden;
    toggle.setAttribute('aria-pressed', String(!graph.hidden));
    win.emit('graph', !graph.hidden);
    if (graph.hidden) { bars.replaceChildren(); layout = ''; buckets.clear(); }
    else {
      refresh();
      scroll.scrollTop = scroll.scrollHeight;
    }
  });
  return { refresh };
}
