import { clamp, rgba } from '../util.js';
import { T } from '../theme.js';
import { bands, bandName } from '../audio/compression.js';
import { hzText } from './spectrum.js';
import { undoGate } from './mixerlogic.js';

export const colors = ['#65c3d1', '#76c995', '#e8ad61'];

export function bandGraph(store, spectrum, editor) {
  const { canvas, view } = spectrum, gate = undoGate(store);
  const splits = ['lowX', 'highX'];
  const pos = (key) => view.x(Math.min(view.max, editor.state()[key]));
  let drag, hover;
  function draw({ g, left, top, bottom, right }) {
    const edges = [left, ...splits.map(pos), right];
    const selected = editor.current();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '600 11px Inter, "Noto Sans", sans-serif';
    for (let i = 0; i < 3; i++) {
      const x = edges[i], width = edges[i + 1] - x, band = bands[i];
      const on = selected === band;
      g.fillStyle = rgba(colors[i], on ? 0.15 : 0.035);
      g.fillRect(x, top, width, bottom - top);
      const mode = editor.state()[band + 'Mode'];
      let name = bandName(band);
      if (mode !== 'compress' && width > 115) name += mode === 'mute' ? ' · Muted' : ' · Bypass';
      if (width > g.measureText(name).width + 32) {
        g.fillStyle = on ? T.textBright : T.rulerText;
        g.fillText(name, x + width / 2, top + 13);
      }
      g.fillStyle = colors[i];
      if (on) g.fillRect(x, bottom - 2, width, 2);
    }
    for (const [i, key] of splits.entries()) {
      const x = Math.round(edges[i + 1]), on = (drag?.key ?? hover) === key;
      const y = Math.round(top + (bottom - top) * (i ? 0.63 : 0.37));
      g.fillStyle = on ? T.accent : T.text;
      g.fillRect(x, top, 1, bottom - top);
      g.fillRect(x - 6, y - 9, 13, 18);
      g.fillStyle = on ? T.accentInk : T.gridA;
      g.fillRect(x - 2, y - 5, 1, 10);
      g.fillRect(x + 2, y - 5, 1, 10);
    }
  }
  function hit({ x, y }) {
    if (!view.w || y < view.top || y > view.bottom) return;
    const d = splits.map((key) => Math.abs(pos(key) - x));
    if (Math.min(...d) > 11) return;
    // When the splits coincide both handles are still reachable.
    if (Math.abs(d[0] - d[1]) < 4) return splits[y < (view.top + view.bottom) / 2 ? 0 : 1];
    return splits[d[0] < d[1] ? 0 : 1];
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || drag || !view.w) return;
    const xy = spectrum.point(e), key = hit(xy);
    if (!key) {
      if (xy.y >= view.top && xy.y <= view.bottom && xy.x >= view.left && xy.x <= view.right) {
        editor.select(xy.x < pos('lowX') ? 'low' : xy.x > pos('highX') ? 'high' : 'mid');
      }
      return;
    }
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    drag = { key, x: xy.x, start: pos(key), id: e.pointerId };
    gate.arm();
  });
  function move(e) {
    const point = spectrum.point(e);
    if (!drag) {
      hover = hit(point);
      canvas.style.cursor = hover ? 'ew-resize' : 'pointer';
      return;
    }
    if (drag.id !== e.pointerId) return;
    const { key, x, start } = drag, { min, max } = editor.meta(key);
    if (!drag.moved && Math.abs(x - point.x) < 1.5) return;
    drag.moved = true;
    const dx = (point.x - x) * (e.shiftKey ? 0.2 : 1);
    const value = clamp(Math.round(view.frequency(start + dx)), min, max);
    if (editor.params[key] !== value) {
      gate.commit();
      editor.set(key, value);
    }
  }
  function stop(e) {
    if (drag && e?.pointerId != null && e.pointerId !== drag.id) return;
    if (drag && e?.type === 'pointerup') move(e);
    const id = drag?.id;
    drag = hover = null;
    if (id != null && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  canvas.addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, stop);
  canvas.addEventListener('pointerleave', () => { hover = null; });
  canvas.addEventListener('dblclick', (e) => {
    const key = hit(spectrum.point(e));
    if (key) editor.change(key, editor.meta(key).def);
  });
  function message() {
    const key = drag?.key ?? hover;
    return key && editor.meta(key).label + ' · ' + hzText(editor.state()[key]);
  }
  return { draw, stop, message };
}
