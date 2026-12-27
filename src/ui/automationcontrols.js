import { clamp, h } from '../util.js';
import { formatPosition, readPosition } from '../musicaltime.js';
import { MIN_LENGTH, movePoints, setLevels, stretchCurve } from '../automationedit.js';
import { normToValue, valueToNorm, targetRange } from '../automation.js';
import { CURVES, isPeriodic, bendable } from '../automationcurve.js';
import { displayLevel, SHAPES } from './automationplot.js';
import { showMenuBelow } from './menu.js';
import { createSnapSelect } from './snapselect.js';
import { automationUnits } from './parameterunits.js';
import { icon } from './icons.js';
import { scrollingToolbar } from './scrollbars.js';
import { showToast } from './toast.js';

const compact = (value) => String(Number(value.toPrecision(10)));
const caption = (text) => h('span', { class: 'ae-label' }, text);
const button = (name, hint, run, text = '') => h('button', {
  class: 'tbtn ae-' + name, 'aria-label': hint.split(' · ')[0], 'data-hint': hint, onClick: run,
}, icon(name), text ? caption(text) : null);
const toggle = (btn, on) => {
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
};

function field(name, hint, run, focus) {
  const el = h('input', { name, type: name === 'position' ? 'text' : 'number', step: 'any',
    'aria-label': hint.split(' · ')[0], 'data-hint': hint, spellcheck: false });
  const restore = () => { el.value = el.dataset.last ?? ''; };
  el.addEventListener('focus', () => el.select());
  el.addEventListener('change', () => {
    if (el.value === el.dataset.last) return;
    try {
      if (el.type === 'number' && !Number.isFinite(el.valueAsNumber)) throw new RangeError('Enter a number.');
      run(el.type === 'number' ? el.valueAsNumber : el.value);
    } catch (error) { showToast(error.message); }
    restore();
  });
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); restore(); focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); el.dispatchEvent(new Event('change')); focus(); }
  });
  return el;
}

function update(el, value, reset) {
  if (reset || document.activeElement !== el || el.dataset.last !== value) el.value = value;
  el.dataset.last = value;
}

export function automationControls(app, state, ops) {
  const { store } = app;
  const { read, focus, commit, shape, curveMenu, redraw, visit } = ops;
  const toggleSlide = () => { state.slide = !state.slide; redraw(); };
  const mode = (name) => { state.mode = name; state.hover = null; focus(); redraw(); };
  const points = button('pencil', 'Edit points · Drag a diamond to shape a segment', () => mode('points'), 'Points');
  const steps = button('graph', 'Draw steps · Shift draws held steps', () => mode('steps'), 'Steps');
  const slide = button('slide', 'Slide · Move later points and the curve end together', toggleSlide, 'Slide');
  const snap = createSnapSelect(app);
  snap.setAttribute('aria-label', 'Snap to grid');
  const fit = button('fit', 'Fit entire curve · Double-click the ruler', () => ops.zoom(0));
  const out = button('minus', 'Zoom out', () => ops.zoom(0.5));
  const into = button('plus', 'Zoom in · Ctrl and mouse wheel', () => ops.zoom(2));
  const more = button('more', 'Automation actions', () => showMenuBelow(more, ops.actions()));
  more.setAttribute('aria-haspopup', 'menu');
  const length = field('length', 'Curve length in steps', (len) => {
    if (len < MIN_LENGTH) throw new RangeError('Enter a positive length.');
    if (len !== read().len) commit(state.stretch ? stretchCurve(read(), len) : { len });
  }, focus);
  length.min = MIN_LENGTH;
  const lengthMode = h('button', { class: 'dd ae-length-mode', 'aria-haspopup': 'menu',
    'data-hint': 'Length mode · Keep time positions or stretch the whole curve',
    onClick: () => showMenuBelow(lengthMode, ['Trim or extend', 'Stretch to fit'].map((label, i) => ({
      label, checked: Number(state.stretch) === i, action: () => { state.stretch = !!i; redraw(); },
    }))) }, caption('Length'), icon('chevronDown'));
  const toolbar = h('div', { class: 'pr-toolbar ae-toolbar' },
    h('div', { class: 'tb-group ae-tools', role: 'group', 'aria-label': 'Automation tools' }, points, steps, slide), snap,
    h('div', { class: 'tb-flex' }), h('div', { class: 'ae-length' }, lengthMode, length, caption('steps')),
    h('div', { class: 'pr-sep' }), h('div', { class: 'tb-group ae-zoom' }, out, fit, into), more);
  scrollingToolbar(toolbar);

  const prev = button('chevronRight', 'Previous point', () => visit(state.cursor - 1));
  const next = button('chevronRight', 'Next point', () => visit(state.cursor + 1));
  prev.classList.add('ae-prev');
  const count = h('span', { class: 'ae-count' });
  const position = field('position', 'Position in bars and steps · 2:1 is the start of bar 2', (text) => {
    const auto = read();
    const x = readPosition(text, store.barSteps);
    if (!Number.isFinite(x)) throw new RangeError('Enter a bar and step, such as 2:1.5.');
    const dx = x - auto.points[state.cursor].x;
    const moved = movePoints(auto, state.selection, dx, 0, state.slide);
    if (Math.abs(moved.dx - dx) > 1e-6) throw new RangeError('The point would cross a neighbour or the end of the curve.');
    commit(moved);
  }, focus);
  const level = field('level', 'Point value', (v) => {
    const a = read(), range = targetRange(store, a.target);
    if (state.normalized || !range) commit(setLevels(a, state.selection, v));
    else {
      const { factor } = automationUnits(store, a.target);
      if (v < Number(compact(range.min * factor)) || v > Number(compact(range.max * factor)))
        throw new RangeError(`Use a value from ${compact(range.min * factor)} to ${compact(range.max * factor)}.`);
      v /= factor;
      commit(setLevels(a, state.selection, valueToNorm(store, a.target, v)));
    }
  }, focus);
  const unit = h('button', { class: 'ae-unit', onClick: () => { state.normalized = !state.normalized; redraw(); } });
  const shapeLabel = h('span');
  const curve = h('button', { class: 'dd ae-shape', 'aria-haspopup': 'menu', onClick: () => showMenuBelow(curve, curveMenu()) },
    shapeLabel, icon('chevronDown'));
  const parameter = field('parameter', 'Bend', (v) => {
    const pt = read().points[state.segment];
    shape(isPeriodic(pt.curve) ? { cycles: v } : { tension: v / 100 });
  }, focus);
  const parameterLabel = caption('Bend');
  const inspector = h('div', { class: 'ae-inspector' },
    h('div', { class: 'ae-nav' }, prev, count, next),
    h('label', {}, caption('Time'), position),
    h('div', { class: 'ae-value' }, unit, level),
    h('div', { class: 'tb-flex' }),
    h('div', { class: 'ae-segment' }, caption('Curve'), curve),
    h('label', {}, parameterLabel, parameter));
  const hint = h('span', { class: 'ae-tip' });
  const status = h('span', { class: 'ae-status' });
  const footer = h('div', { class: 'ae-footer' }, hint, status);

  function refresh(auto, reset) {
    const list = auto.points;
    const current = list[state.cursor], seg = list[state.segment];
    const periodic = isPeriodic(seg.curve), hold = !periodic && !bendable(seg.curve);
    const range = targetRange(store, auto.target), normalized = state.normalized || !range;
    toggle(points, state.mode === 'points');
    toggle(steps, state.mode === 'steps');
    toggle(slide, state.slide);
    slide.disabled = state.mode === 'steps';
    out.disabled = fit.disabled = !state.view;
    lengthMode.firstChild.textContent = state.stretch ? 'Stretch' : 'Length';
    lengthMode.setAttribute('aria-label', state.stretch ? 'Stretch to fit' : 'Trim or extend');
    update(length, compact(auto.len), reset);
    count.textContent = state.selection.size > 1 ? state.selection.size + ' sel.' : state.cursor + 1 + ' / ' + list.length;
    prev.disabled = state.cursor === 0;
    next.disabled = state.cursor === list.length - 1;
    update(position, formatPosition(current.x, store.barSteps), reset);
    const { suffix, factor } = automationUnits(store, auto.target);
    const name = normalized ? '0–1' : suffix || 'Value';
    unit.textContent = name;
    unit.setAttribute('aria-pressed', String(normalized));
    unit.setAttribute('aria-label', 'Use normalized levels');
    unit.dataset.hint = normalized ? 'Show control values' : 'Switch to normalized levels from 0 to 1';
    level.min = normalized ? 0 : compact(range.min * factor);
    level.max = normalized ? 1 : compact(range.max * factor);
    level.setAttribute('aria-label', normalized ? 'Normalized level' : 'Point value · ' + name);
    level.dataset.hint = `${level.min} to ${level.max} · Click ${name} to change units`;
    const real = normToValue(store, auto.target, current.y) * factor;
    const digits = suffix.endsWith('%') || Math.abs(real) >= 100 ? 2 : 5;
    update(level, normalized ? String(+current.y.toFixed(6)) : String(+real.toFixed(digits)), reset);
    const description = 'Segment from point ' + (state.segment + 1) + ' to ' + (state.segment + 2);
    shapeLabel.textContent = SHAPES[seg.curve ?? CURVES[0]];
    curve.setAttribute('aria-label', description + ' · ' + shapeLabel.textContent);
    curve.dataset.hint = description;
    curve.disabled = list.length < 2;
    parameterLabel.textContent = periodic ? 'Cycles' : 'Bend %';
    parameter.setAttribute('aria-label', periodic ? 'Divisions or peaks' : 'Bend percent');
    parameter.dataset.hint = periodic ? 'Divisions or peaks · 2 to 32' : 'Curve bend · −100% to 100%';
    parameter.min = periodic ? 2 : -100;
    parameter.max = periodic ? 32 : 100;
    parameter.disabled = hold || list.length < 2;
    update(parameter, hold ? '' : compact(periodic ? seg.cycles ?? 4 : +((seg.tension || 0) * 100).toFixed(2)), reset);
    const pt = state.hover?.kind === 'point' ? list[state.hover.index] : null;
    const at = pt ?? current;
    const pos = clamp(at.x, 0, auto.len);
    status.textContent = formatPosition(pos, store.barSteps) + '  ·  ' + displayLevel(store, auto.target, at.y);
    hint.textContent = state.tip || (state.mode === 'steps' ? 'Drag to draw on the grid   ·   Shift draws held steps'
      : state.hover?.kind === 'handle' ? 'Drag vertically   ·   Ctrl for fine control   ·   Right-click to reset'
      : state.hover?.kind === 'point' ? 'Ctrl locks time   ·   Shift locks level   ·   Alt skips snap'
      : state.hover?.kind === 'ruler' ? 'Click to seek in the song   ·   Double-click to fit'
      : state.slide ? 'Slide moves later points with the selection' : 'Drag a diamond to bend   ·   Shift + right-click to split on the curve');
  }
  return { toolbar, inspector, footer, refresh, editLevel: () => { level.focus(); level.select(); } };
}
