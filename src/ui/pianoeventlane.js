import { instructions } from './accessibility.js';
import { clamp, h, noteName } from '../util.js';
import { STEP_LANES, stepValue } from '../stepproperties.js';
import { pickEvent, relativeEvents, eventBrush, eventRamp, eventWriter } from '../pianoevents.js';
import { hint } from './knob.js';
import { showMenuBelow } from './menu.js';

const PROPERTIES = ['v', 'pan', 'mx', 'my', 'fine'];
const fullLabel = { mx: 'Mod X (cutoff)', my: 'Mod Y (resonance)' };
function format(key, value) {
  if (key === 'fine') return `${Math.round(value)} ct`;
  if (key === 'pan') return value === 0 ? 'Center' : `${Math.round(Math.abs(value) * 100)}% ${value < 0 ? 'L' : 'R'}`;
  return `${Math.round(value * 100)}%`;
}

const DEFAULT_HEIGHT = 86;

function installEventDivider({ win, main, canvas, label, root }) {
  const divider = h('div', {
    role: 'separator', tabIndex: 0, class: 'pr-lane-divider', 'aria-label': 'Event lane height',
    'aria-orientation': 'horizontal', 'aria-valuemin': 0, 'aria-keyshortcuts': 'Shift+Enter',
  });
  main.append(divider);
  let desired = DEFAULT_HEIGHT, collapsed = false, drag = null;
  try {
    desired = Number(localStorage.getItem('openstudio.eventHeight')) || DEFAULT_HEIGHT;
    collapsed = localStorage.getItem('openstudio.eventCollapsed') === 'true';
  } catch { /* temporary session */ }
  const maxHeight = () => Math.max(48, Math.round(main.clientHeight * 0.55));
  function resize(value = desired, save = false) {
    const height = collapsed ? 0 : Math.round(clamp(value, 48, maxHeight()));
    main.style.setProperty('--events-height', `${height || 7}px`);
    main.classList.toggle('events-off', collapsed);
    divider.setAttribute('aria-valuemax', maxHeight());
    divider.setAttribute('aria-valuenow', height);
    divider.setAttribute('aria-valuetext', collapsed ? 'Hidden' : `${height} pixels`);
    divider.dataset.hint = collapsed ? 'Click to show the event lane · Shift+Enter'
      : 'Drag to resize the event lane · Right-click or Shift+Enter to hide · Double-click to reset';
    if (save && !collapsed) desired = height;
    if (!save) return;
    try {
      localStorage.setItem('openstudio.eventHeight', String(desired));
      localStorage.setItem('openstudio.eventCollapsed', String(collapsed));
    } catch { /* temporary session */ }
  }
  function toggle() {
    if (document.activeElement === canvas || document.activeElement === label) root.focus({ preventScroll: true });
    collapsed = !collapsed;
    drag = null;
    resize(desired, true);
  }
  // The grid needs its final height when layout centers a note requested
  // from a rack preview. A hidden window reports zero height until shown.
  win.on('show', () => resize());
  new ResizeObserver(() => { if (main.clientHeight) resize(); }).observe(main);
  divider.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    divider.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, height: label.offsetHeight };
  });
  divider.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    const value = drag.height + drag.y - e.clientY;
    if (collapsed && value < 6) return;
    collapsed = false;
    resize(value, true);
  });
  divider.addEventListener('pointerup', (e) => {
    if (drag?.id === e.pointerId && collapsed) toggle();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(type, (e) => {
    if (drag?.id === e.pointerId) drag = null;
  });
  divider.addEventListener('contextmenu', (e) => { e.preventDefault(); toggle(); });
  divider.addEventListener('dblclick', () => resize(DEFAULT_HEIGHT, true));
  divider.addEventListener('keydown', (e) => {
    if (e.shiftKey && e.key === 'Enter') return;
    const height = label.offsetHeight;
    const values = { ArrowUp: height + 8, ArrowDown: height - 8, Home: 48, End: maxHeight(), Enter: DEFAULT_HEIGHT };
    if (!Object.hasOwn(values, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (collapsed) {
      if (e.key !== 'ArrowDown') toggle();
      return;
    }
    resize(values[e.key], true);
  });
  return { toggle, visible: () => !collapsed };
}

export function installEventLane({ win, main, canvas, label, root, grid, store, S, notes, emitNotes, invalidate }) {
  const divider = installEventDivider({ win, main, canvas, label, root });
  const title = h('span');
  const readout = h('span', { class: 'pr-event-value' });
  label.append(title, h('span', { class: 'caret' }, '▾'), readout);
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'slider');
  canvas.setAttribute('aria-orientation', 'vertical');
  root.append(instructions(canvas, 'Left and right visit notes. Up and down adjust the value. Delete resets it.'));
  let active = null, drag = null, wheel = null;
  const lane = () => STEP_LANES[S.lane];

  function announce(n) {
    active = n;
    S.eventNote = n;
    const value = n ? stepValue(n, S.lane) : lane().def;
    const text = format(S.lane, value);
    readout.textContent = n ? text : '';
    canvas.setAttribute('aria-label', n ? `${noteName(n.p)}, step ${Math.round(n.s * 100) / 100 + 1}, ${lane().name}` : lane().name);
    canvas.setAttribute('aria-valuenow', value);
    canvas.setAttribute('aria-valuetext', n ? text : 'No notes');
    canvas.setAttribute('aria-disabled', String(!n));
  }
  function refresh() {
    if (drag) return;
    const list = notes();
    const selected = S.selection.values().next().value;
    const next = active && list.includes(active) ? active : selected && list.includes(selected) ? selected : list[0];
    announce(next ?? null);
  }
  function choose(key) {
    S.lane = key;
    title.textContent = lane().name;
    label.setAttribute('aria-label', `Event lane, ${lane().name}`);
    canvas.setAttribute('aria-valuemin', lane().min);
    canvas.setAttribute('aria-valuemax', lane().max);
    refresh();
    invalidate();
  }
  label.addEventListener('click', () => showMenuBelow(label, PROPERTIES.map((key) => ({
    label: fullLabel[key] || STEP_LANES[key].name, checked: S.lane === key, action: () => choose(key),
  }))));
  choose(S.lane);

  function location(e) {
    const r = canvas.getBoundingClientRect();
    const { min, max } = lane();
    const frac = clamp((r.bottom - e.clientY - 8) / (r.height - 16), 0, 1);
    const point = { step: (e.clientX - r.left + grid.scrollLeft) / S.px, value: min + frac * (max - min) };
    const hit = pickEvent(notes(), S.selection, S.lane, point, S.px, r.height);
    return { hit, point };
  }
  const checkpoint = () => store.checkpoint();
  const targets = (n) => S.selection.has(n) ? S.selection : [n];
  function change(hit, changed) {
    if (hit) announce(hit);
    if (changed) { emitNotes(); invalidate(); }
  }
  function paint(e) {
    if (e.pointerId !== drag?.id) return;
    const { hit, point } = location(e);
    if (drag.ramp) {
      if (!drag.started) {
        if (Math.abs(e.clientX - drag.x) < 3) return;
        drag.started = true;
        change(drag.hit, drag.ramp(drag.start));
      }
      if (hit) point.step = hit.s;
      change(hit, drag.ramp(point));
    } else if (drag.adjust) {
      change(drag.hit, drag.adjust(point.value - drag.original));
    } else {
      const { note, changed } = drag.brush(hit, point);
      change(note, changed);
    }
    if (active) hint.set(`${noteName(active.p)} · ${lane().name} ${format(S.lane, stepValue(active, S.lane))}`);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (drag || ![0, 2].includes(e.button)) return;
    e.preventDefault();
    root.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const { hit, point } = location(e);
    wheel = null;
    drag = { id: e.pointerId, hit, x: e.clientX };
    if (e.button === 2) {
      drag.start = { ...point, step: hit?.s ?? point.step };
      drag.ramp = eventRamp(S.selection.size ? S.selection : notes(), S.lane, checkpoint);
      return;
    }
    if (hit && (e.shiftKey || S.selection.has(hit))) {
      drag.original = stepValue(hit, S.lane);
      drag.adjust = relativeEvents(e.shiftKey ? [hit] : targets(hit), S.lane, checkpoint);
    } else drag.brush = eventBrush(notes(), S.lane, checkpoint);
    paint(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) { paint(e); return; }
    const { hit } = location(e);
    if (hit && hit !== active) { announce(hit); invalidate(); }
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  function end() {
    if (!drag) return;
    drag = null;
    hint.clear();
    refresh();
  }
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerId !== drag?.id) return;
    if (drag.ramp && !drag.started && drag.hit) {
      change(drag.hit, eventWriter(S.lane, checkpoint)(drag.hit, lane().def));
    }
    end();
  });
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  for (const event of ['project', 'selection', 'patterns']) store.on(event, () => {
    active = null;
    wheel = null;
    end();
    refresh();
  });
  store.on('notes', refresh);
  window.addEventListener('blur', end);
  win.on('hide', end);

  function adjacent(direction) {
    const list = notes();
    if (!list.length) return;
    const order = [...list].sort((a, b) => a.s - b.s || a.p - b.p);
    const n = order[clamp(order.indexOf(active) + direction, 0, order.length - 1)];
    announce(n);
    const x = n.s * S.px;
    if (x - grid.scrollLeft < 8 || x - grid.scrollLeft > grid.clientWidth - 8) grid.scrollLeft = x - grid.clientWidth / 2;
    invalidate();
  }
  canvas.addEventListener('focus', () => { refresh(); invalidate(); });
  canvas.addEventListener('blur', invalidate);
  canvas.addEventListener('keydown', (e) => {
    if (!active || drag || e.ctrlKey || e.metaKey || e.altKey) return;
    const d = (S.lane === 'fine' ? 1 : 0.01) * (e.shiftKey ? 10 : 1);
    const val = stepValue(active, S.lane);
    const values = {
      ArrowUp: val + d, ArrowDown: val - d, PageUp: val + 10 * d, PageDown: val - 10 * d,
      Home: lane().min, End: lane().max, Delete: lane().def, Backspace: lane().def,
    };
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') adjacent(e.key === 'ArrowLeft' ? -1 : 1);
    else if (Object.hasOwn(values, e.key)) change(active, eventWriter(S.lane, checkpoint)(active, values[e.key]));
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // Consecutive wheel ticks on the same selection form a single gesture.
  let clearHint;
  function wheelVelocity(hit, amount) {
    const now = performance.now();
    const previous = store.undoStack.at(-1);
    if (!wheel || hit !== wheel.hit || wheel.selection !== S.selection || wheel.count !== S.selection.size ||
        now - wheel.time > 600 || wheel.previous !== previous) {
      wheel = { hit, selection: S.selection, count: S.selection.size, delta: 0, adjust: relativeEvents(targets(hit), 'v', checkpoint) };
    }
    wheel.time = now;
    wheel.delta += amount;
    change(hit, wheel.adjust(wheel.delta));
    wheel.previous = store.undoStack.at(-1);
    hint.set(`${noteName(hit.p)} · Velocity ${format('v', hit.v)}`);
    clearTimeout(clearHint);
    clearHint = setTimeout(() => hint.clear(), 700);
  }
  return { ...divider, wheelVelocity };
}
