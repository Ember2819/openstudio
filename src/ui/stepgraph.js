import { instructions } from './accessibility.js';
import { clamp, h, MAX_PITCH, noteName, ROOT_NOTE } from '../util.js';
import { noteStep } from '../stepedit.js';
import { STEP_LANES as LANES, graphStroke, columnValue, setColumn, stepBuckets } from '../stepproperties.js';
import { icon } from './icons.js';
import { rackOffset } from './rackgrid.js';

function format(key, value) {
  if (key === 'p') return noteName(Math.round(value));
  if (key === 'fine') return `${Math.round(value)} ct`;
  return `${Math.round(value * 100)}%`;
}

export function installStepGraph(store, win, scroll, footer, viewport) {
  const toggle = h('button', { class: 'cr-graph-toggle', 'aria-pressed': 'false', 'data-hint': 'Edit step velocity, pan, pitch, timing and modulation' }, icon('graph'), 'Graph');
  win.titleExtra.prepend(toggle);
  const name = h('span', { class: 'cr-graph-name' });
  const select = h('select', { 'aria-label': 'Step property' }, Object.entries(LANES).map(([key, lane]) => h('option', { value: key }, lane.name)));
  const readout = h('span', { class: 'cr-graph-value' });
  const help = h('span', { class: 'cr-graph-help' }, 'Ctrl drag all · Right drag ramp · Alt reset');
  const bars = h('div', {
    class: 'cr-pads cr-bars', role: 'slider', tabIndex: 0, 'aria-orientation': 'vertical',
  });
  const graph = h('div', { class: 'cr-graph', hidden: true },
    h('div', { class: 'cr-left' }, name, h('span', { class: 'select-field' }, select), readout, help), bars);
  graph.append(instructions(bars, 'Left and right move between hits. Up and down change the value. Delete resets it.'));
  scroll.insertBefore(graph, footer);
  let drag = null, buckets = new Map(), layout = '', active = 0, highlighted = null;
  let range = LANES.v;
  const notes = () => store.currentPattern.notes[store.selectedChannel?.id] || [];
  const root = () => store.selectedChannel?.rootPitch ?? ROOT_NOTE;
  const resetValue = () => select.value === 'p' ? root() : LANES[select.value].def;
  const barAt = (step) => bars.children[step - viewport().first];

  function announce(step) {
    const list = buckets.get(step);
    const key = select.value, lane = LANES[key];
    const value = list ? columnValue(list, key) : resetValue();
    highlighted?.classList.remove('active');
    active = step;
    highlighted = list && barAt(step);
    highlighted?.classList.add('active');
    readout.textContent = list ? `${step + 1} · ${format(key, value)}` : 'Add a step';
    bars.setAttribute('aria-label', `${name.textContent}, step ${step + 1}, ${lane.name}`);
    bars.setAttribute('aria-valuemin', lane.min);
    bars.setAttribute('aria-valuemax', lane.max);
    bars.setAttribute('aria-valuenow', value);
    bars.setAttribute('aria-valuetext', list ? format(key, value) : 'No hit');
    bars.setAttribute('aria-disabled', String(!list));
  }

  function drawBar(i) {
    const el = barAt(i);
    if (!el) return;
    const list = buckets.get(i);
    el.classList.toggle('empty', !list);
    if (!list) return;
    const value = columnValue(list, select.value);
    const fraction = clamp((value - range.min) / (range.max - range.min), 0, 1);
    const origin = range.min < 0 ? 0.5 : 0;
    el.style.setProperty('--bar-bottom', `${100 * Math.min(fraction, origin)}%`);
    el.style.setProperty('--bar-height', `${100 * Math.abs(fraction - origin)}%`);
  }

  function refresh() {
    if (graph.hidden || drag) return;
    const channel = store.selectedChannel;
    const { first, end, group } = viewport();
    if (layout !== `${first}:${end}:${group}`) {
      const fragment = document.createDocumentFragment();
      for (let i = first; i < end; i++) fragment.append(h('div', { class: `cr-bar empty${i && i % group === 0 ? ' gap' : ''}`, dataset: { step: i } }));
      bars.replaceChildren(fragment);
      layout = `${first}:${end}:${group}`;
    }
    name.textContent = channel?.name ?? 'No channel';
    graph.style.setProperty('--ch-color', channel?.color ?? 'var(--accent)');
    range = LANES[select.value];
    const list = notes();
    if (select.value === 'p') {
      // Make individual semitones easy to hit around the root and retain
      // the full MIDI range for keyboard input and imported scores.
      const span = { min: Math.max(0, root() - 12), max: Math.min(MAX_PITCH, root() + 12) };
      for (const n of list) { span.min = Math.min(span.min, n.p); span.max = Math.max(span.max, n.p); }
      range = span;
    }
    bars.classList.toggle('bipolar', range.min < 0);
    buckets = stepBuckets(list, first, end);
    let earliest = end;
    for (let i = first; i < end; i++) {
      drawBar(i);
      if (buckets.has(i) && i < earliest) earliest = i;
    }
    announce(buckets.has(active) ? active : earliest < end ? earliest : first);
  }

  function pointAt(e) {
    const r = bars.getBoundingClientRect();
    const col = document.elementFromPoint(e.clientX, clamp(e.clientY, r.top + 1, r.bottom - 1))?.closest('.cr-bar');
    if (!col || !bars.contains(col)) return null;
    return {
      step: Number(col.dataset.step),
      value: range.min + clamp((r.bottom - e.clientY) / r.height, 0, 1) * (range.max - range.min),
    };
  }

  function paint(point) {
    if (drag.mode === 'reset') point.value = resetValue();
    const changed = drag.stroke(point);
    if (changed.length) {
      for (const i of changed) drawBar(i);
      store.emit('notes');
    }
    if (buckets.has(point.step)) announce(point.step);
  }

  bars.addEventListener('pointerdown', (e) => {
    if (drag || (e.button !== 0 && e.button !== 2)) return;
    const point = pointAt(e);
    if (!point) return;
    e.preventDefault();
    const mode = e.altKey ? 'reset' : e.button === 2 ? 'ramp' : e.ctrlKey || e.metaKey ? 'scale' : 'draw';
    if (mode === 'scale' && !buckets.has(point.step)) return;
    bars.setPointerCapture(e.pointerId);
    const columns = mode === 'scale' ? stepBuckets(notes()) : buckets;
    const stroke = graphStroke(columns, select.value, mode, viewport().count, () => store.checkpoint());
    drag = { id: e.pointerId, mode, stroke, anchor: point, ramping: false };
    // Right-click resets. Start the ramp only after crossing another step.
    if (mode !== 'ramp') paint(point);
  });
  bars.addEventListener('pointermove', (e) => {
    const point = pointAt(e);
    if (!point) return;
    if (!drag) {
      if (buckets.has(point.step)) announce(point.step);
      return;
    }
    if (drag.id !== e.pointerId) return;
    if (drag.mode === 'ramp' && !drag.ramping) {
      if (point.step === drag.anchor.step) return;
      drag.ramping = true;
      paint(drag.anchor);
    }
    paint(point);
  });
  bars.addEventListener('contextmenu', (e) => e.preventDefault());
  const end = () => { drag = null; refresh(); };
  bars.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    if (drag.mode === 'ramp' && !drag.ramping) paint({ step: drag.anchor.step, value: resetValue() });
    end();
  });
  bars.addEventListener('lostpointercapture', end);
  bars.addEventListener('pointercancel', end);

  function moveToHit(dir) {
    let next = null;
    for (const n of notes()) {
      const step = noteStep(n);
      if (dir * (step - active) > 0 && (next == null || dir * (step - next) < 0)) next = step;
    }
    if (next == null) return;
    active = next;
    const { first, end, group } = viewport();
    if (active < first || active >= end) scroll.scrollLeft = rackOffset(active, group);
    else {
      const pad = barAt(active);
      const extent = scroll.getBoundingClientRect();
      const rect = pad.getBoundingClientRect();
      const left = graph.firstChild.getBoundingClientRect().right + 2;
      if (rect.left < left) scroll.scrollLeft += Math.floor(rect.left - left);
      if (rect.right > extent.right - 8) scroll.scrollLeft += Math.ceil(rect.right - extent.right + 8);
      announce(active);
    }
  }
  bars.addEventListener('keydown', (e) => {
    if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = select.value, lane = LANES[key];
    const nudge = (key === 'p' || key === 'fine' ? 1 : 0.01) * (e.shiftKey ? 10 : 1);
    const list = buckets.get(active);
    const value = list && columnValue(list, key);
    const values = {
      ArrowUp: value + nudge, ArrowDown: value - nudge, PageUp: value + 10 * nudge, PageDown: value - 10 * nudge,
      Home: lane.min, End: lane.max, Delete: resetValue(), Backspace: resetValue(),
    };
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') moveToHit(e.key === 'ArrowLeft' ? -1 : 1);
    else if (Object.hasOwn(values, e.key)) {
      if (list && setColumn(list, key, values[e.key], () => store.checkpoint(), { end: viewport().count })) store.emit('notes');
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });

  select.addEventListener('change', end);
  select.addEventListener('keydown', (e) => e.stopPropagation());
  for (const event of ['selection', 'channels']) store.on(event, end);
  for (const event of ['project', 'patterns']) store.on(event, () => { drag = null; });
  toggle.addEventListener('click', () => {
    graph.hidden = !graph.hidden;
    toggle.setAttribute('aria-pressed', String(!graph.hidden));
    win.emit('graph', !graph.hidden);
    drag = null;
    if (graph.hidden) { bars.replaceChildren(); layout = ''; buckets.clear(); }
    else {
      refresh();
      const selected = scroll.querySelector('.cr-row.selected');
      if (selected) {
        const rect = selected.getBoundingClientRect();
        const top = scroll.querySelector('.cr-header').getBoundingClientRect().bottom;
        const bottom = graph.getBoundingClientRect().top;
        if (rect.top < top) scroll.scrollTop += Math.floor(rect.top - top);
        if (rect.bottom > bottom) scroll.scrollTop += Math.ceil(rect.bottom - bottom);
      }
    }
  });
  return { refresh };
}
