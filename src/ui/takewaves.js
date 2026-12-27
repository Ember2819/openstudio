import { clamp, h, rgba } from '../util.js';
import { T, mix } from '../theme.js';
import { envelopeView } from './clipenvelope.js';
import { drawWaveform } from './peaks.js';
import { sizeCanvas } from './draw.js';
import { snapSize, snapRound } from './snap.js';
import { formatDuration } from '../musicaltime.js';

let serial = 0;

/** All rows share one horizontal scale, including short last passes.
 * Large stacks only draw the waveforms that are currently on screen. */
export function takeWaves(app, passes, bounds, map, select, setRange) {
  const { store } = app;
  const id = 'tk-row-' + ++serial + '-';
  const list = h('div', { class: 'tk-list', tabIndex: 0, role: 'listbox', 'aria-label': 'Recording passes' });
  const span = bounds.end - bounds.start;
  const pct = (p) => (100 * (p - bounds.start) / span) + '%';
  const visible = new Set();
  const sd = 15 / store.project.bpm, tempo = map.varies ? map : null;
  const rowOf = new Map();
  let active = -1;
  function draw(row) {
    const { box, canvas, clips } = row;
    const w = box.clientWidth, h = box.clientHeight;
    if (!w || !h) return;
    const c = canvas.getContext('2d');
    sizeCanvas(canvas, c, w, h);
    const px = w / span;
    const beat = store.beatSteps, bar = store.barSteps;
    let step = beat * px >= 10 ? beat : bar;
    while (step * px < 10) step *= 2;
    for (let s = Math.ceil(bounds.start / step) * step; s < bounds.end; s += step) {
      c.fillStyle = s % bar ? T.gridLineBeat : T.gridLineBar;
      c.fillRect(Math.round((s - bounds.start) * px), 0, 1, h);
    }
    for (const clip of clips) {
      const buffer = store.samples.get(clip.sampleId)?.buffer;
      const x = (clip.start - bounds.start) * px;
      const width = clip.len * px;
      c.fillStyle = clip.mute ? rgba(T.text, 0.03) : rgba(T.green, 0.1);
      c.fillRect(x, 0, width, h);
      c.fillStyle = clip.mute ? T.textDim : mix(T.green, T.text, 0.25);
      c.fillRect(x, (h - 1) / 2, width, 1);
      if (!buffer) continue;
      const view = envelopeView(clip, buffer, sd, tempo, x, width, h - 6, w);
      const gain = clip.gain ?? 1;
      drawWaveform(c, buffer, clip, x, 3, width, h - 6, w, sd, tempo, (u) => view.level(u) * gain);
      if (!clip.mute) {
        c.fillStyle = T.green;
        c.fillRect(x, h - 2, width, 2);
      }
    }
  }
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) { visible.add(target); draw(rowOf.get(target)); }
      else visible.delete(target);
    }
  }, { root: list, rootMargin: '90px' });

  function build({ number, clips, live }, index) {
    const sample = store.samples.get(clips[0].sampleId);
    const name = sample?.name?.replace(/\.[^./]+$/, '') || 'Audio';
    const label = 'Pass ' + number;
    const subtitle = /^Take \d+$/.test(name) ? 'Track ' + (clips[0].track + 1) : name;
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    const box = h('div', { class: 'tk-wave' }, canvas, h('i', { class: 'tk-range' }));
    const status = live === clips.length ? 'In edit' : live ? 'Partial' : 'Unused';
    const length = clips.reduce((n, c) => n + map.timeAt(c.start + c.len) - map.timeAt(c.start), 0);
    const duration = formatDuration(length);
    const item = h('div', {
      class: 'tk-row' + (live ? ' live' : ''), id: id + index, role: 'option', 'aria-selected': 'false',
      'aria-label': [label, subtitle, status, duration].join(', '), dataset: { pass: number },
      onClick: (e) => {
        if (!e.target.closest('.tk-wave')) { list.focus({ preventScroll: true }); select(index); }
      },
    }, h('div', { class: 'tk-id' }, h('strong', {}, label), h('small', { title: name }, subtitle)), box,
    h('div', { class: 'tk-state' }, h('strong', {}, status), h('small', {}, duration)));
    list.append(item);
    rowOf.set(box, { box, canvas, clips, index });
    observer.observe(box);
    return item;
  }
  const rows = passes.map(build);
  const redraw = () => { for (const target of visible) draw(rowOf.get(target)); };
  const resize = new ResizeObserver(redraw);
  resize.observe(list);

  function pick(i) {
    if (active === i) return;
    rows[active]?.setAttribute('aria-selected', 'false');
    active = i;
    const item = rows[i];
    item.setAttribute('aria-selected', 'true');
    list.setAttribute('aria-activedescendant', item.id);
    item.scrollIntoView({ block: 'nearest' });
  }
  let drag;
  list.addEventListener('pointerdown', (e) => {
    const box = e.target.closest('.tk-wave');
    if (!box || drag || e.button !== 0) return;
    e.preventDefault();
    list.focus({ preventScroll: true });
    select(rowOf.get(box).index);
    const rect = box.getBoundingClientRect();
    const grid = e.altKey ? 0 : snapSize(app.ui.snap, rect.width / span, store.beatSteps, store.barSteps);
    const at = (x) => clamp(snapRound(bounds.start + (x - rect.left) * span / rect.width, grid), bounds.start, bounds.end);
    drag = { id: e.pointerId, x: e.clientX, start: at(e.clientX), at };
    list.setPointerCapture(e.pointerId);
  });
  function move(e) {
    if (e.pointerId !== drag?.id) return;
    const a = drag.start, b = drag.at(e.clientX);
    if (Math.abs(e.clientX - drag.x) < 3 || Math.abs(a - b) < 1e-5) {
      drag.range = null;
      showRange(range);
      return;
    }
    drag.range = { start: Math.min(a, b), end: Math.max(a, b) };
    showRange(drag.range);
  }
  list.addEventListener('pointermove', move);
  list.addEventListener('pointerup', (e) => {
    if (e.pointerId !== drag?.id) return;
    move(e);
    if (drag.range) setRange(drag.range);
    drag = null;
  });
  let range;
  list.addEventListener('lostpointercapture', () => { if (drag) { drag = null; showRange(range); } });
  function showRange(r) {
    list.classList.toggle('partial', !!r);
    if (!r) return;
    list.style.setProperty('--tk-left', pct(r.start));
    list.style.setProperty('--tk-width', 100 * (r.end - r.start) / span + '%');
  }
  function position(step) {
    list.classList.toggle('playing', step != null);
    if (step != null) list.style.setProperty('--tk-pos', pct(step));
  }
  function dispose() {
    resize.disconnect();
    observer.disconnect();
    visible.clear();
  }
  return { list, pick, redraw, position, dispose, range(r) { range = r; showRange(r); } };
}
