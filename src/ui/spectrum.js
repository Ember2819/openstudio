import { clamp, h, noteName, rgba } from '../util.js';
import { T } from '../theme.js';
import { icon } from './icons.js';

export const hzText = (f) => f >= 1000 ? +(f / 1000).toFixed(2) + ' kHz' : Math.round(f) + ' Hz';
const axis = [20, 30, 50, 70, 100, 150, 200, 300, 500, 700, 1000, 1500, 2000, 3000, 5000, 7000, 10000, 15000, 20000];
const labels = new Set([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);

function pitch(f) {
  const key = 69 + 12 * Math.log2(f / 440);
  const cents = Math.round((key - Math.round(key)) * 100);
  return noteName(Math.round(key)) + (cents ? ' ' + (cents > 0 ? '+' : '') + cents + ' ct' : '');
}

/** The spectrum stays independent of the filter overlay. Freezing holds the
 * measured bins so the curve and the pointer readout can still be edited. */
export function spectrumView(engine, live, eq = false) {
  const canvas = h('canvas', { class: 'fxw-graph', role: 'img',
    'aria-label': eq ? 'Equalizer response and output spectrum' : 'Output spectrum' });
  const g = canvas.getContext('2d');
  const area = h('div', { class: 'fxw-graph-wrap' }, canvas);
  const readout = h('span', { class: 'spec-readout' });
  const hold = h('button', { class: 'btn', 'aria-pressed': 'false', 'data-hint': 'Keep maximum levels until switched off' }, 'Peak hold');
  const freeze = h('button', { class: 'btn', 'aria-pressed': 'false', 'data-hint': 'Freeze the spectrum while audio keeps playing' }, icon('pause'), 'Freeze');
  const tools = h('div', { class: 'spec-tools' }, readout, hold, freeze);
  let w, height, bottom, right, max, frequencies, samples, trace, peaks, pointer;
  const rate = () => engine.ctx?.sampleRate ?? 44100;
  const top = 14, left = 35;
  const x = (hz) => left + Math.log(hz / 20) / Math.log(max / 20) * (right - left);
  const frequency = (px) => 20 * (max / 20) ** clamp((px - left) / (right - left), 0, 1);
  const y = (level) => top + (bottom - top) * (eq ? (18 - level) / 36 : -level / 90);
  const db = (py) => clamp(18 - 36 * (py - top) / (bottom - top), -18, 18);
  const view = { x, y, db, frequency, g };
  function resize() {
    // Size only the backing store. An inline CSS pixel width would keep
    // the canvas at its old size when the window is dragged or tiled.
    w = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!w || !height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    bottom = height - 24;
    right = w - 18;
    max = Math.min(rate() / 2, 20000);
    const count = clamp(Math.round(right - left) + 1, 64, 1600);
    frequencies = Float32Array.from({ length: count }, (_, i) => frequency(left + (right - left) * i / (count - 1)));
    trace = new Float32Array(count);
    Object.assign(view, { w, height, left, top, right, bottom, frequencies, max });
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener('pointermove', (e) => { pointer = point(e); });
  canvas.addEventListener('pointerleave', () => { pointer = null; });
  for (const button of [hold, freeze]) button.addEventListener('click', () => {
    button.setAttribute('aria-pressed', String(button.classList.toggle('on')));
    if (button === hold) peaks = null;
  });

  function grid() {
    g.fillStyle = T.gridA;
    g.fillRect(0, 0, w, height);
    g.font = '10.5px Inter, "Noto Sans", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = T.rulerText;
    let last = -Infinity;
    for (const hz of axis) {
      if (hz > max) continue;
      const at = Math.round(x(hz));
      const label = labels.has(hz);
      g.fillStyle = label ? T.gridLineBeat : T.gridLineStep;
      g.fillRect(at, top, 1, bottom - top);
      if (label && at - last >= 36 && (hz === max || right - at >= 30)) {
        g.fillStyle = T.rulerText;
        g.fillText(hz >= 1000 ? hz / 1000 + 'k' : hz, at, height - 11);
        last = at;
      }
    }
    g.textAlign = 'right';
    const marks = eq ? [18, 12, 6, 0, -6, -12, -18] : [0, -12, -24, -36, -48, -60, -72, -84];
    for (const level of marks) {
      const at = Math.round(y(level));
      g.fillStyle = eq && !level ? T.gridLineBar : T.gridLineBeat;
      g.fillRect(left, at, right - left, 1);
      g.fillStyle = T.rulerText;
      g.fillText((level > 0 ? '+' : '') + level, left - 7, at);
    }
  }

  function plot(bins, tilt, color, fill) {
    const bin = bins.length / (rate() / 2);
    let start = Math.max(1, Math.floor(frequencies[0] * bin));
    for (let i = 0; i < frequencies.length; i++) {
      const f = frequencies[i];
      const end = Math.min(bins.length, Math.floor((frequencies[i + 1] ?? f) * bin));
      let peak = bins[Math.min(bins.length - 1, start)];
      for (let j = start + 1; j < end; j++) peak = Math.max(peak, bins[j]);
      start = end;
      const level = (Number.isFinite(peak) ? peak : -120) + tilt * Math.log2(f / 1000);
      trace[i] = top + clamp(-level / 90, 0, 1) * (bottom - top);
    }
    g.beginPath();
    const step = (right - left) / (trace.length - 1);
    for (let i = 0; i < trace.length; i++) g.lineTo(left + i * step, trace[i]);
    g.strokeStyle = color;
    g.lineWidth = 1.2;
    g.stroke();
    if (!fill) return;
    g.lineTo(right, bottom);
    g.lineTo(left, bottom);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }

  function draw(overlay, message, hint) {
    if (!w || !height) return;
    const fx = live(), analyser = fx?.analyser;
    const tilt = eq ? 3 : fx?.params?.slope ?? 3;
    grid();
    if (analyser) {
      if (samples?.length !== analyser.frequencyBinCount) {
        samples = new Float32Array(analyser.frequencyBinCount).fill(-Infinity);
        peaks = null;
      }
      if (!freeze.classList.contains('on')) analyser.getFloatFrequencyData(samples);
      if (hold.classList.contains('on')) {
        peaks ??= samples.slice();
        for (let i = 0; i < peaks.length; i++) peaks[i] = Math.max(peaks[i], samples[i]);
        plot(peaks, tilt, rgba(T.accent, 0.65));
      }
      plot(samples, tilt, eq ? rgba(T.text, 0.44) : T.accent, rgba(eq ? T.text : T.accent, eq ? 0.13 : 0.2));
    }
    let text = w < 450
      ? (eq ? 'Drag to edit · Scroll for Q' : 'Point to inspect')
      : (eq ? 'Drag a band · Scroll for Q · Shift-drag to listen' : 'Move across the spectrum to inspect a frequency');
    if (hint) text = hint;
    if (pointer && pointer.x >= left && pointer.x <= right && pointer.y >= top && pointer.y <= bottom) {
      const hz = frequency(pointer.x);
      const i = Math.round(hz * (samples?.length ?? 0) * 2 / rate());
      const level = samples?.[i];
      text = [hzText(hz), pitch(hz), Number.isFinite(level) && level >= -120 ? level.toFixed(1) + ' dBFS' : '−∞ dBFS'].join('  ·  ');
      g.fillStyle = rgba(T.text, 0.3);
      g.fillRect(Math.round(pointer.x), top, 1, bottom - top);
    }
    if (overlay) overlay(view, fx);
    const label = message || text;
    if (readout.textContent !== label) {
      readout.textContent = label;
      readout.dataset.hint = label;
    }
  }
  return { canvas, area, tools, point, draw, view, dispose: () => observer.disconnect() };
}
