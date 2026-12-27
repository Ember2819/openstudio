import { normToValue, valueToNorm } from '../automation.js';
import { drawbarWeights } from '../audio/synths.js';
import { FRAMES } from '../audio/wavetable.js';
import { clamp, h } from '../util.js';
import { showAutomationMenu } from './knob.js';
import { harmonicCycle, morphCycle, oscillatorCycle, tableCycles, wavePath } from './instrumentwaves.js';

const target = (ch, key) => ({ kind: 'chparam', id: ch.id, key });

function plot(width, height, ...parts) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const name of parts) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('class', name);
    svg.append(path);
  }
  return svg;
}

// The graph and the controls next to it edit the very same parameters.
// One drag, including a two-axis decay/sustain edit, owns one undo step.
export function graphDrag(el, store, ch, begin) {
  let drag;
  function update(e) {
    if (!drag || drag.id !== e.pointerId || !el.isConnected || ch.params !== drag.params || store.channel(ch.id) !== ch) return;
    const changes = drag.read(e);
    if (!Object.entries(changes).some(([key, value]) => value !== ch.params[key])) return;
    if (!drag.changed) store.checkpoint();
    drag.changed = true;
    Object.assign(ch.params, changes);
    store.dirty = true;
    store.emit('channelParams', ch.id);
  }
  el.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0) return;
    const read = begin(e, el.getBoundingClientRect());
    if (!read) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, params: ch.params, read };
    update(e);
  });
  el.addEventListener('pointermove', update);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, (e) => {
    if (drag?.id !== e.pointerId) return;
    if (type === 'pointerup') update(e);
    drag = null;
  });
}

export function amplitudeGraph(store, ch, sync) {
  const curve = plot(240, 74, 'fill', 'curve');
  const el = h('div', { class: 'inst-scope inst-envelope', role: 'img',
    'aria-label': 'Amplitude envelope. Adjust with Attack, Decay, Sustain and Release.' }, curve);
  const [fill, line] = curve.children;
  const handles = new Map();
  for (const [key, hint] of [
    ['attack', 'Drag horizontally for attack'],
    ['decay', 'Drag horizontally for decay and vertically for sustain'],
    ['sustain', 'Drag vertically for sustain'],
    ['release', 'Drag horizontally for release'],
  ]) {
    const dot = h('span', { class: 'inst-handle', 'data-stage': key, 'data-hint': hint });
    dot.addEventListener('contextmenu', (e) => showAutomationMenu(e, target(ch, key)));
    handles.set(key, dot);
    el.append(dot);
  }
  const norm = (key) => valueToNorm(store, target(ch, key), ch.params[key]);
  const span = { attack: 46, decay: 46, release: 52 };
  graphDrag(el, store, ch, (start, rect) => {
    const key = start.target.dataset.stage;
    if (!handles.has(key)) return;
    const time = norm(key), level = ch.params.sustain, value = ch.params[key];
    return (e) => {
      const dx = (e.clientX - start.clientX) * 240 / rect.width;
      const dy = (e.clientY - start.clientY) * 74 / rect.height;
      const patch = {};
      if (span[key]) patch[key] = dx === 0 ? value : normToValue(store, target(ch, key), time + dx / span[key]);
      if (key === 'decay' || key === 'sustain') patch.sustain = clamp(level - dy / 56, 0, 1);
      return patch;
    };
  });
  const place = (key, x, y) => {
    const dot = handles.get(key);
    dot.style.left = x / 240 * 100 + '%';
    dot.style.top = y / 74 * 100 + '%';
  };
  let last;
  sync.push(() => {
    const p = ch.params;
    const values = [p.attack, p.decay, p.sustain, p.release];
    if (last && last.every((v, i) => v === values[i])) return;
    last = values;
    // Times use the same logarithmic scale as the knobs. The flat
    // segment is a held key. Decay and release mirror the amp curves.
    const a = 24 + span.attack * norm('attack');
    const d = a + 16 + span.decay * norm('decay');
    const s = 158, r = s + 15 + span.release * norm('release');
    const level = 65 - p.sustain * 56;
    place('attack', a, 9);
    place('decay', d, level);
    place('sustain', s, level);
    place('release', r, 65);
    let path = `M8 65L${a} 9`;
    for (let i = 1; i <= 24; i++) {
      const u = i / 24;
      path += `L${a + (d - a) * u} ${65 - 56 * Math.max(p.sustain, 0.0001) ** u}`;
    }
    path += `L${s} ${level}`;
    for (let i = 1; i <= 30; i++) {
      const u = i / 30;
      path += `L${s + (r - s) * u} ${65 - 56 * p.sustain * Math.exp(-4.8 * u)}`;
    }
    line.setAttribute('d', path);
    fill.setAttribute('d', path + 'V65Z');
  });
  return el;
}

export function oscillatorGraph(ch, key, sync) {
  const svg = plot(200, 64, 'curve');
  const el = h('span', { class: 'inst-scope inst-wave' }, svg);
  let wave;
  sync.push(() => {
    if (wave === ch.params[key]) return;
    wave = ch.params[key];
    svg.firstChild.setAttribute('d', wavePath(oscillatorCycle(wave), 2));
  });
  return el;
}

export function wavetableGraph(store, ch, sync) {
  const svg = plot(200, 76, ...Array(FRAMES).fill('frame'), 'curve');
  const cursor = h('span', { class: 'inst-cursor' });
  const el = h('div', { class: 'inst-scope inst-table', 'data-hint': 'Drag across the table to set position' }, svg, cursor);
  graphDrag(el, store, ch, (e, rect) => (move) => ({ position: clamp((move.clientX - rect.left) / rect.width, 0, 1) }));
  el.addEventListener('contextmenu', (e) => showAutomationMenu(e, target(ch, 'position')));
  let name, pos;
  sync.push(() => {
    const { table, position } = ch.params;
    if (name === table && pos === position) return;
    if (name !== table) {
      tableCycles(table).forEach((cycle, i) => {
        const part = svg.children[i];
        part.setAttribute('d', wavePath(cycle, 1, 158, 56 - i * 5, 14));
        part.setAttribute('transform', `translate(${4 + i * 4.8} 0)`);
      });
    }
    pos = position;
    name = table;
    svg.lastChild.setAttribute('d', wavePath(morphCycle(table, pos), 1, 158, 56 - pos * 35, 14));
    svg.lastChild.setAttribute('transform', `translate(${4 + pos * 33.6} 0)`);
    cursor.style.left = pos * 100 + '%';
  });
  return el;
}

export function organGraph(ch, sync) {
  const svg = plot(200, 64, 'curve');
  let last;
  sync.push(() => {
    const weights = drawbarWeights(ch.params);
    if (last && last.every((v, i) => v === weights[i])) return;
    last = weights;
    svg.firstChild.setAttribute('d', wavePath(harmonicCycle(weights), 2));
  });
  return h('div', { class: 'inst-scope inst-organ-wave', 'data-hint': 'Tone shaped by the nine drawbars' }, svg);
}

/** The delay line is excited by a triangle at the pick position. */
export function pickGraph(store, ch, sync) {
  const svg = plot(240, 70, 'fill', 'curve');
  const dot = h('span', { class: 'inst-handle' });
  const el = h('div', { class: 'inst-scope inst-pick', 'data-hint': 'Drag to move the pick between the bridge and the middle' }, svg, dot);
  graphDrag(el, store, ch, (e, rect) => (move) => {
    const x = ((move.clientX - rect.left) * 240 / rect.width - 6) / 228;
    return { pick: clamp(x, 0.05, 0.5) };
  });
  el.addEventListener('contextmenu', (e) => showAutomationMenu(e, target(ch, 'pick')));
  sync.push(() => {
    const x = 6 + 228 * ch.params.pick;
    dot.style.left = x / 240 * 100 + '%';
    dot.style.top = '20%';
    const path = `M6 55L${x} 14L234 55`;
    svg.firstChild.setAttribute('d', path + 'Z');
    svg.lastChild.setAttribute('d', path);
  });
  return el;
}
