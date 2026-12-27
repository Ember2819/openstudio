import { clamp, rgba } from '../util.js';
import { T, contrast } from '../theme.js';
import { EQ_TYPES, hasGain } from '../audio/equalizer.js';
import { showMenu } from './menu.js';
import { undoGate } from './mixerlogic.js';
import { hzText } from './spectrum.js';

// Reuse the same number and colour on the graph and its keyboard tabs.
export const bandColors = ['#e17c79', '#e8a655', '#d6c55c', '#7cc18a', '#5fc4d3', '#80a4f0', '#bb91e1'];
const order = bandColors.map((_, i) => i + 1);

function point(view, p, n) {
  const gain = hasGain(p['type' + n]) ? p['g' + n] : 0;
  return { x: view.x(Math.min(p['f' + n], view.max)), y: view.y(gain) };
}

function drawPoint(view, p, n, focus, hover) {
  const { x, y } = point(view, p, n);
  const { g } = view;
  const radius = focus ? 10 : 8;
  const enabled = p['enabled' + n], color = bandColors[n - 1];
  g.beginPath();
  g.arc(x, y, radius, 0, Math.PI * 2);
  g.fillStyle = enabled ? color : T.gridA;
  g.fill();
  g.lineWidth = focus || hover ? 2 : 1;
  g.strokeStyle = enabled ? T.gridA : color;
  g.stroke();
  if (focus || hover) {
    g.beginPath();
    g.arc(x, y, radius + 2, 0, Math.PI * 2);
    g.lineWidth = 1.5;
    g.strokeStyle = focus ? T.text : color;
    g.stroke();
  }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 11px Inter, sans-serif';
  g.fillStyle = enabled ? '#15191e' : T.text;
  g.fillText(n, x, y + 0.5);
}

function curve(view, data, color, fill, level) {
  const { g, left, right, top, bottom } = view;
  const dx = (right - left) / (data.length - 1);
  g.beginPath();
  for (let i = 0; i < data.length; i++) g.lineTo(left + i * dx, view.y(data[i] - level));
  g.strokeStyle = color;
  g.lineWidth = fill ? 1.1 : 2;
  g.stroke();
  if (fill) {
    g.lineTo(right, view.y(0));
    g.lineTo(left, view.y(0));
    g.closePath();
    const gradient = g.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, rgba(color, 0.46));
    gradient.addColorStop(0.5, rgba(color, 0.10));
    gradient.addColorStop(1, rgba(color, 0.46));
    g.fillStyle = gradient;
    g.fill();
  }
}

export function eqGraph(store, spectrum, live, editor) {
  const { canvas, view } = spectrum;
  const gate = undoGate(store), wheel = undoGate(store);
  const state = () => live()?.params ?? editor.params;
  let hover, drag, response;
  function draw(view, fx) {
    const { g, left, right, top, bottom, frequencies } = view;
    const p = state(), active = editor.current();
    if (fx?.response) {
      if (response?.fx !== fx || response.revision !== fx.revision || response.freqs !== frequencies || response.active !== active) {
        response = {
          fx, revision: fx.revision, freqs: frequencies, active,
          full: fx.response(frequencies), band: fx.response(frequencies, [active - 1]),
        };
      }
      g.save();
      g.beginPath();
      g.rect(left, top, right - left, bottom - top);
      g.clip();
      if (p['enabled' + active]) curve(view, response.band, bandColors[active - 1], true, p.out);
      curve(view, response.full, contrast(T.accent, T.gridA) > 3 ? T.accent : T.textBright, false, 0);
      g.restore();
    }
    for (const n of order) if (n !== active) drawPoint(view, p, n, false, n === hover);
    drawPoint(view, p, active, true, false);
  }

  function hit(xy) {
    if (!view.w) return;
    const p = state();
    let best, distance = 15;
    for (const n of order) {
      const pt = point(view, p, n);
      const delta = Math.hypot(pt.x - xy.x, pt.y - xy.y);
      if (delta < distance || (delta === distance && n === editor.current())) {
        best = n;
        distance = delta;
      }
    }
    return best;
  }
  function readout() {
    const n = drag?.band ?? hover;
    if (!n) return;
    const p = state(), type = p['type' + n];
    const gain = p['g' + n];
    return [n + ' · ' + EQ_TYPES[type], hzText(p['f' + n]),
      hasGain(type) && (gain > 0 ? '+' : '') + gain.toFixed(1) + ' dB',
      'Q ' + p['q' + n].toFixed(2), !p['enabled' + n] && 'Bypassed'].filter(Boolean).join('  ·  ');
  }
  function edit(patch, history = gate) {
    const p = editor.params;
    const keys = Object.keys(patch).filter((k) => p[k] !== patch[k]);
    if (keys.length) {
      history.commit();
      for (const k of keys) editor.set(k, patch[k]);
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !view.w) return;
    const xy = spectrum.point(e);
    const band = hit(xy);
    if (!band) return;
    e.preventDefault();
    editor.select(band);
    const center = point(view, state(), band);
    if (e.shiftKey && !editor.listen()) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { band, start: xy, center, id: e.pointerId, solo: e.shiftKey, q: state()['q' + band] };
    gate.arm();
  });
  function move(e) {
    const xy = spectrum.point(e);
    if (!drag) {
      hover = hit(xy);
      canvas.style.cursor = hover ? 'grab' : 'crosshair';
      return;
    }
    if (e.pointerId !== drag.id) return;
    const { center, start, band: n, solo } = drag;
    const dx = xy.x - start.x, dy = xy.y - start.y;
    if (!drag.moved && Math.hypot(dx, dy) < 1.5) return;
    drag.moved = true;
    const freq = Math.round(view.frequency(center.x + dx));
    if (solo) { editor.listen(freq, clamp(drag.q * 2 ** (-dy / 52), 0.1, 18)); return; }
    const patch = {};
    if (!e.ctrlKey && !e.metaKey) patch['f' + n] = freq;
    if (!e.altKey && hasGain(editor.params['type' + n])) patch['g' + n] = Math.round(view.db(center.y + dy) * 10) / 10;
    if (Object.keys(patch).length) patch['enabled' + n] = true;
    edit(patch);
  }
  canvas.addEventListener('pointermove', move);
  function stop(e) {
    if (!drag || e && e.pointerId !== drag.id) return;
    if (e?.type === 'pointerup') move(e);
    const { id, solo } = drag;
    drag = null;
    if (solo) editor.release();
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    hover = null;
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, stop);
  canvas.addEventListener('pointerleave', () => { hover = null; });
  let wheelBand;
  canvas.addEventListener('wheel', (e) => {
    const n = hit(spectrum.point(e));
    if (!n || drag || !e.deltaY) return;
    e.preventDefault();
    editor.select(n);
    if (wheelBand !== n) wheel.arm();
    wheelBand = n;
    wheel.burst();
    const key = 'q' + n;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    edit({ [key]: Math.round(clamp(editor.params[key] * factor, 0.1, 18) * 100) / 100 }, wheel);
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => {
    const n = hit(spectrum.point(e));
    if (n && !e.shiftKey) editor.reset(n);
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const n = hit(spectrum.point(e));
    if (!n) return;
    editor.select(n);
    showMenu(editor.menu(n), e.clientX, e.clientY);
  });
  return { draw, readout, stop, sweeping: () => !!drag?.solo };
}
