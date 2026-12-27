import { clamp, h, rgba } from '../util.js';
import { EFFECT_DEFS } from '../audio/effects.js';
import { ECHO_STEPS, delayMs } from '../audio/delay.js';
import { T, contrast } from '../theme.js';
import { undoGate } from './mixerlogic.js';

const divisions = Object.keys(ECHO_STEPS).sort((a, b) => ECHO_STEPS[a] - ECHO_STEPS[b]);
const ms = (v) => +(v.toFixed(1)) + ' ms';
const pct = (v) => Math.round(v * 100) + '%';

// The vertical spacing represents feedback gain before tone filtering.
// A fixed grid during a gesture keeps the time axis under the pointer.
function echoes(canvas, interval, p, span) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.fillStyle = T.gridA;
  g.fillRect(0, 0, w, h);
  const x0 = 35, x1 = w - 20;
  const y0 = 12, y1 = h - 22, mid = Math.round((y0 + y1) / 2);
  const x = (t) => Math.round(x0 + (x1 - x0) * t / span);
  const step = span / (x1 - x0);
  const scale = 10 ** Math.floor(Math.log10(step * 56));
  const tick = [1, 2, 2.5, 5, 10].find((n) => n * scale >= step * 56) * scale;
  g.font = '10.5px Inter, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let t = 0; t <= span; t += tick) {
    const at = x(t);
    g.fillStyle = t ? T.gridLineBeat : T.gridLineBar;
    g.fillRect(at, y0, 1, y1 - y0);
    g.fillStyle = T.rulerText;
    g.fillText(!t ? '0' : span >= 2000 ? +(t / 1000).toFixed(2) + ' s' : ms(t), at, h - 10);
  }
  for (const y of [y0, mid, y1]) {
    g.fillStyle = y === mid ? T.gridLineBar : T.gridLineBeat;
    g.fillRect(x0, y, x1 - x0, 1);
  }
  const colors = [T.accent, T.green].map((c) => contrast(c, T.gridA) >= 2.5 ? c : T.textBright);
  const ping = p.mode === 'ping-pong';
  const spacing = (x1 - x0) * interval / span;
  const bar = clamp(Math.round(spacing / 9), 2, 7);
  for (const c of [0, 1]) {
    const dir = c ? 1 : -1;
    g.font = 'bold 11px Inter, sans-serif';
    g.fillStyle = colors[c];
    g.fillText(c ? 'R' : 'L', 17, mid + dir * (mid - y0) / 2);
    for (let i = 1; i <= Math.min(200, span / interval); i++) {
      if (ping && (i - 1) % 2 !== c) continue;
      const level = p.feedback ** (i - 1);
      if (level < 0.01) break;
      const at = x(i * interval);
      const height = Math.max(2, Math.round((mid - y0 - 6) * level));
      g.fillStyle = rgba(colors[c], 0.85);
      g.fillRect(at - Math.floor(bar / 2), mid + dir * 2, bar, dir * height);
      g.fillStyle = colors[c];
      g.fillRect(at - Math.floor(bar / 2) - 1, mid + dir * (height + 2), bar + 2, dir * 2);
      if (spacing >= 46 && at + 34 < w && i <= 4 && (ping || !c)) {
        g.font = '10.5px Inter, sans-serif';
        g.fillStyle = T.textDim;
        g.fillText(pct(level), at + 23, mid + dir * Math.max(10, height));
      }
    }
  }
}

export function delayEditor(app, root, slot, live, knobFor, set) {
  const { store, transport } = app, { params: p } = slot;
  const gate = undoGate(store);
  const meta = (key) => EFFECT_DEFS.delay.params.find((m) => m.key === key);
  const control = (key) => knobFor(meta(key), 40);
  const manual = control('time'), synced = control('sync');
  const mode = control('mode');
  const time = h('span', { class: 'echo-ms' }), bpm = h('span', { class: 'echo-bpm' });
  const canvas = h('canvas', { class: 'echo-graph', role: 'img',
    'data-hint': 'Drag left or right for time and up or down for feedback · Levels are relative to the first repeat, before tone filtering' });
  const tap = h('button', { class: 'btn echo-tap',
    'data-hint': 'Tap at least twice to set a free delay time, up to 1.2 seconds' }, 'Tap time');
  const strip = h('div', { class: 'echo-readout' }, time, bpm,
    h('span', { class: 'echo-help' }, 'Drag ↔ time · ↕ feedback'), tap);
  const choices = ['Free', 'Sync'].map((label, i) => h('button', {
    class: 'btn', 'data-hint': i ? 'Follow project tempo and tempo automation' : 'Use the saved time in milliseconds',
    onClick: () => change('sync', i ? lastSync : 'free'),
  }, label));
  const source = h('div', { class: 'echo-source', role: 'group', 'aria-label': 'Delay timing' }, choices);
  const panel = h('div', { class: 'echo-panel' },
    h('div', { class: 'echo-mode' }, source, mode),
    h('div', { class: 'echo-bank' }, manual, synced, control('feedback'), control('tone'), control('mix')));
  root.append(h('div', { class: 'echo-figure' }, canvas), strip, panel);

  let last, resetTap, taps = [];
  let lastSync = '1/8 dotted', drag, signature, span;
  const observer = new ResizeObserver(() => { signature = null; });
  observer.observe(canvas);
  const active = () => canvas.isConnected && root.contains(canvas);
  function change(key, value) {
    if (!active() || p[key] === value) return;
    store.checkpoint();
    set(key, value);
  }
  function sync(key) {
    signature = null;
    if (key && key !== 'sync') return;
    const free = p.sync === 'free';
    if (!free) lastSync = p.sync;
    choices.forEach((btn, i) => {
      const active = i === Number(!free);
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('on', active);
    });
    manual.hidden = !free;
    synced.hidden = free;
    tap.disabled = !free;
    clearTaps();
  }
  function update() {
    const values = live()?.params ?? p;
    const tempo = transport.playing ? transport.currentBpm() : store.project.bpm;
    const interval = delayMs(values, tempo);
    const id = [values.mode, interval, tempo, values.feedback, T.gridA, T.accent, T.green, !!drag].join('/');
    if (signature === id) return;
    signature = id;
    // Leave a consistent ruler over a useful range of delay times.
    const scale = 10 ** Math.floor(Math.log10(interval));
    span = drag?.span ?? Math.ceil(7.5 * interval / scale) * scale;
    time.textContent = ms(interval);
    bpm.textContent = +tempo.toFixed(2) + ' BPM';
    canvas.setAttribute('aria-label', 'Repeat levels · ' + values.mode + ' · ' + ms(interval) + ' · Feedback ' + pct(values.feedback));
    echoes(canvas, interval, values, span);
  }

  function clearTaps() {
    clearTimeout(resetTap);
    tap.textContent = 'Tap time';
    last = undefined;
    taps = [];
  }
  tap.addEventListener('click', () => {
    if (!active() || p.sync !== 'free') return;
    const now = performance.now(), gap = now - last;
    if (gap < 20) return;
    last = now;
    clearTimeout(resetTap);
    resetTap = setTimeout(clearTaps, 1200);
    if (!Number.isFinite(gap) || gap > 1200) {
      taps = [];
      gate.arm();
      tap.textContent = 'Tap again';
      return;
    }
    tap.textContent = 'Tap time';
    taps.push(gap);
    if (taps.length > 4) taps.shift();
    const value = Math.round(taps.reduce((a, b) => a + b, 0) / taps.length);
    if (value !== p.time) { gate.commit(); set('time', value); }
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || drag || !span) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    gate.arm();
    drag = { x: e.clientX, y: e.clientY, time: p.time, timing: divisions.indexOf(p.sync), feedback: p.feedback, id: e.pointerId, span };
  });
  function move(e) {
    if (!drag || e.pointerId !== drag.id || !active()) return;
    const dx = e.clientX - drag.x, dy = drag.y - e.clientY;
    const adjust = (key, v) => {
      if (p[key] === v) return;
      gate.commit();
      set(key, v);
    };
    if (dx || drag.horizontal) {
      drag.horizontal = true;
      if (drag.timing < 0) adjust('time', clamp(Math.round(drag.time + dx * drag.span / (canvas.clientWidth - 55)), 20, 1200));
      else adjust('sync', divisions[clamp(drag.timing + Math.round(dx / 24), 0, divisions.length - 1)]);
    }
    if (dy || drag.vertical) {
      drag.vertical = true;
      adjust('feedback', clamp(Math.round((drag.feedback + dy / 150) * 100) / 100, 0, 0.95));
    }
  }
  function stop(e) {
    if (e?.pointerId == null) clearTaps();
    if (!drag || e?.pointerId != null && e.pointerId !== drag.id) return;
    if (e?.type === 'pointerup') move(e);
    const id = drag.id;
    drag = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  canvas.addEventListener('pointermove', move);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, stop);
  window.addEventListener('blur', stop);
  sync();
  update();
  return {
    update, sync, stop,
    dispose() { stop(); observer.disconnect(); window.removeEventListener('blur', stop); },
  };
}
