import { clamp, rgba } from '../util.js';
import { T, contrast } from '../theme.js';
import { transferCurve } from '../audio/compression.js';
import { seconds } from './dynamicsmeter.js';
import { undoGate } from './mixerlogic.js';

const tick = (db) => (db > 0 ? '+' : '') + db;

export function dynamicsGraph(canvas, store, type, target, state, set) {
  const g = canvas.getContext('2d'), gate = undoGate(store);
  const limiter = type === 'limiter';
  const min = limiter ? -36 : -72, max = 12;
  const left = 32, top = 13;
  let right, bottom, transfer = false, drag, curve, signature, hover;
  const y = (db) => bottom - (bottom - top) * clamp((db - min) / (max - min), 0, 1);
  const x = (db) => left + (right - left) * clamp((db - min) / (max - min), 0, 1);
  const level = () => state()[target.key];
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const at = (pos) => min + (max - min) * clamp(
    transfer ? (pos.x - left) / (right - left) : (bottom - pos.y) / (bottom - top), 0, 1);
  const timeX = (age) => right - (right - left) * age / seconds;
  const keyX = () => x(level() - (limiter ? state().gain : 0));

  function grid() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return false;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    right = w - 18;
    bottom = h - 23;
    g.fillStyle = T.gridA;
    g.fillRect(0, 0, w, h);
    g.font = '10.5px Inter, "Noto Sans", sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let i = max; i >= min; i -= 6) {
      const py = Math.round(y(i));
      g.fillStyle = i === 0 ? T.gridLineBar : i % 12 ? T.gridLineStep : T.gridLineBeat;
      g.fillRect(left, py, right - left, 1);
      if (i % 12 && (!limiter || bottom - top < 134)) continue;
      g.fillStyle = T.rulerText;
      g.fillText(tick(i), left - 6, py);
    }
    g.textAlign = 'center';
    const marks = transfer ? (max - min) / 12 : seconds;
    for (let i = 0; i <= marks; i++) {
      const db = min + i * 12;
      const px = Math.round(transfer ? x(db) : timeX(seconds - i));
      g.fillStyle = transfer && !db ? T.gridLineBar : T.gridLineBeat;
      g.fillRect(px, top, 1, bottom - top);
      g.fillStyle = T.rulerText;
      g.fillText(transfer ? tick(db) : (i - seconds) + ' s', px, bottom + 12);
    }
    return true;
  }

  function trace(points, key, color, fill) {
    if (points.length < 2) return;
    const now = points.at(-1).time;
    g.beginPath();
    for (const sample of points) g.lineTo(timeX(now - sample.time), y(sample[key]));
    g.lineWidth = key === 'input' ? 1 : 1.6;
    g.strokeStyle = color;
    g.stroke();
    if (fill) {
      g.lineTo(right, bottom);
      g.lineTo(timeX(now - points[0].time), bottom);
      g.closePath();
      g.fillStyle = rgba(color, 0.18);
      g.fill();
    }
  }
  function getCurve() {
    const p = state();
    const key = limiter ? [p.ceiling, p.gain, p.softness] : [p.threshold, p.ratio, p.knee, p.gain];
    if (!signature || key.some((v, i) => v !== signature[i])) {
      signature = key;
      curve = transferCurve(type, p);
    }
    return curve;
  }
  function response(sample) {
    const db = getCurve();
    g.beginPath();
    g.moveTo(left, bottom);
    g.lineTo(right, top);
    g.lineWidth = 1.2;
    g.strokeStyle = T.textDim;
    g.stroke();
    g.beginPath();
    for (let i = min; i <= max; i += 0.25) g.lineTo(x(i), y(db(i)));
    g.lineWidth = 2;
    g.strokeStyle = T.green;
    g.stroke();
    const input = hover && !drag ? at(hover) : sample?.input;
    if (input >= min) {
      g.beginPath();
      g.arc(x(input), y(db(input)), 4.5, 0, 2 * Math.PI);
      g.fillStyle = T.green;
      g.fill();
      g.strokeStyle = T.gridA;
      g.stroke();
    }
  }
  function marker() {
    const color = contrast(T.accent, T.gridA) >= 3 ? T.accent : T.textBright;
    const px = Math.round(keyX()), py = Math.round(y(level()));
    g.strokeStyle = color;
    g.lineWidth = drag ? 2 : 1.25;
    g.setLineDash([5, 3]);
    g.beginPath();
    if (transfer) { g.moveTo(px, top); g.lineTo(px, bottom); }
    else { g.moveTo(left, py); g.lineTo(right, py); }
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = color;
    g.fillRect(transfer ? px - 7 : right - 10, transfer ? top : py - 6, transfer ? 14 : 10, 12);
    const label = target.label + ' ' + (+level().toFixed(1)) + ' dB';
    const width = g.measureText(label).width + 10;
    const lx = transfer ? (px + width + 12 < right ? px + 10 : px - width - 10) : left + 3;
    const ly = transfer ? top + 7 : py - 10;
    g.fillStyle = rgba(T.gridA, 0.92);
    g.fillRect(lx, ly - 8, width, 16);
    g.fillStyle = color;
    g.fillText(label, lx + width / 2, ly);
  }

  function draw(points, showCurve, visible) {
    transfer = showCurve;
    if (!grid()) return;
    if (transfer) response(points.at(-1));
    else {
      if (visible.input) trace(points, 'input', T.textDim, true);
      if (visible.output) trace(points, 'output', T.green, true);
      if (visible.reduction) trace(points, 'reduction', T.red, false);
    }
    marker();
    if (!hover || drag) return;
    if (transfer) {
      const input = at(hover);
      return input.toFixed(1) + ' dB in  →  ' + getCurve()(input).toFixed(1) + ' dB out';
    }
    const age = seconds * clamp((right - hover.x) / (right - left), 0, 1);
    const time = points.at(-1)?.time - age;
    const sample = points.find((p) => p.time >= time);
    if (!sample || time < points[0].time) return;
    g.fillStyle = rgba(T.text, 0.5);
    g.fillRect(Math.round(hover.x), top, 1, bottom - top);
    return { sample, age };
  }
  function move(e) {
    hover = point(e);
    if (!drag || drag.id !== e.pointerId) return;
    const dx = transfer ? hover.x - drag.start.x : drag.start.y - hover.y;
    if (!drag.moved && Math.abs(dx) < 1.5) return;
    drag.moved = true;
    const range = (max - min) / (transfer ? right - left : bottom - top);
    const value = clamp(Math.round((drag.value + dx * range * (e.shiftKey ? 0.2 : 1)) * 10) / 10, target.min, target.max);
    if (value === state()[target.key]) return;
    gate.commit();
    set(target.key, value);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || drag || !right) return;
    e.preventDefault();
    drag = { id: e.pointerId, value: level(), start: point(e) };
    gate.arm();
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerleave', () => { hover = null; });
  function stop(e) {
    if (e && e.pointerId !== drag?.id) return;
    if (drag && e?.type === 'pointerup') move(e);
    const id = drag?.id;
    drag = hover = null;
    if (id != null && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(event, stop);
  canvas.addEventListener('dblclick', () => {
    if (level() === target.def) return;
    store.checkpoint();
    set(target.key, target.def);
  });
  return { draw, stop };
}
