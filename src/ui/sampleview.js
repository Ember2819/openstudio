import { h, clamp, rgba } from '../util.js';
import { T, appearance } from '../theme.js';
import { nearZero } from '../audio/sampleedit.js';
import { drawSampleWave } from './peaks.js';

const ruler = 22;
function context(canvas, w, h) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  return ctx;
}

function interval(span) {
  const base = 10 ** Math.floor(Math.log10(span));
  return [1, 2, 5, 10].find((i) => i * base >= span) * base;
}

/** Source inspector. Ranges and playheads always address the original
 * recording. A reversed selection plays right to left. Only the selection
 * overlay changes during a trim, so a drag need not rescan a long file. */
export function sampleView(buffer, { read, change, commit, snap }) {
  const { sampleRate: rate, length } = buffer;
  const overview = h('canvas', { class: 'se-overview', 'aria-label': 'Full recording. Drag to pan the zoomed view.', role: 'img' });
  const canvas = h('canvas', {
    class: 'se-wave', role: 'img',
    'aria-label': 'Source waveform. Drag a selection or enter its boundaries in the fields below.',
    'data-hint': 'Drag to select · Shift-drag to move · Wheel to zoom · Double-click for the whole file',
  });
  const raw = document.createElement('canvas');
  const small = document.createElement('canvas');
  const cursor = h('i', { class: 'se-playhead', hidden: true });
  const el = h('div', { class: 'se-display' }, overview, h('div', { class: 'se-detail' }, canvas, cursor));
  let w, height, overviewHeight;
  let lo = 0, hi = length, drag, panning;
  let background, strip;
  const xOf = (frame) => w * (frame - lo) / (hi - lo);
  const fraction = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1);
  };
  const at = (e, zero = true) => {
    const frame = Math.round(lo + fraction(e) * (hi - lo));
    if (!zero || !snap() || e.altKey) return frame;
    const radius = Math.min(Math.floor(rate * 0.005), Math.ceil((hi - lo) / w * 10));
    return nearZero(buffer, frame, radius);
  };

  function paintBackground() {
    const ctx = context(raw, w, height);
    ctx.fillStyle = T.waveBg;
    ctx.fillRect(0, 0, w, height);
    ctx.fillStyle = T.surface;
    ctx.fillRect(0, 0, w, ruler);
    ctx.font = '10px "Noto Sans Mono", monospace';
    ctx.textBaseline = 'middle';
    const px = w / (hi - lo);
    const frames = px >= 2;
    const unit = frames ? 1 : rate;
    const step = interval(92 / (unit * px));
    for (let i = Math.ceil(lo / unit / step); i * step * unit <= hi; i++) {
      const x = Math.round(xOf(i * step * unit));
      ctx.fillStyle = T.gridLineBeat;
      ctx.fillRect(x, ruler - 4, 1, height - ruler + 4);
      ctx.fillStyle = T.textDim;
      const label = frames ? Math.round(i * step) + ' f' : i * step < 1 && step < 0.1
        ? Number((i * step * 1000).toFixed(2)) + ' ms' : Number((i * step).toFixed(5)) + ' s';
      if (x + ctx.measureText(label).width < w - 4) ctx.fillText(label, x + 4, ruler / 2);
    }
    const n = Math.min(buffer.numberOfChannels, 2);
    const band = (height - ruler) / n;
    for (let c = 0; c < n; c++) {
      const y = ruler + band * c;
      ctx.fillStyle = T.gridLineBeat;
      ctx.fillRect(0, Math.round(y + band / 2), w, 1);
      ctx.fillStyle = T.line;
      ctx.fillRect(0, Math.round(y), w, 1);
      ctx.fillStyle = T.text2;
      drawSampleWave(ctx, buffer, w, band - 8, { top: y + 4, start: lo, end: hi, channel: c });
      if (n > 1) {
        ctx.fillStyle = T.surface2;
        ctx.fillRect(6, y + 5, 15, 14);
        ctx.fillStyle = T.text;
        ctx.fillText(c ? 'R' : 'L', 10, y + 12);
      }
    }
    background = true;
  }

  function draw() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    if (w !== canvas.clientWidth || height !== canvas.clientHeight || overviewHeight !== overview.clientHeight) {
      w = canvas.clientWidth; height = canvas.clientHeight; overviewHeight = overview.clientHeight;
      background = strip = false;
    }
    const { start, end, fadeIn, fadeOut, reverse } = read();
    if (!strip) {
      const s = context(small, w, overviewHeight);
      s.fillStyle = T.waveBg;
      s.fillRect(0, 0, w, overviewHeight);
      s.fillStyle = T.textDim;
      drawSampleWave(s, buffer, w, overviewHeight - 4, { top: 2 });
      strip = true;
    }
    const ov = context(overview, w, overviewHeight);
    ov.drawImage(small, 0, 0, w, overviewHeight);
    ov.fillStyle = rgba(T.accent, 0.32);
    ov.fillRect(start / length * w, 0, (end - start) / length * w, overviewHeight);
    const a = lo / length * w, b = hi / length * w;
    if (lo || hi < length) {
      ov.fillStyle = rgba(T.waveBg, 0.6);
      ov.fillRect(0, 0, a, overviewHeight);
      ov.fillRect(b, 0, w - b, overviewHeight);
      ov.strokeStyle = T.textBright;
      ov.strokeRect(a + 0.5, 0.5, Math.max(2, b - a - 1), overviewHeight - 1);
    }
    if (!background) paintBackground();
    const ctx = context(canvas, w, height);
    ctx.drawImage(raw, 0, 0, w, height);
    const x0 = xOf(start), x1 = xOf(end);
    const left = clamp(x0, 0, w), right = clamp(x1, 0, w);
    ctx.fillStyle = rgba(T.waveBg, 0.65);
    ctx.fillRect(0, ruler, left, height - ruler);
    ctx.fillRect(right, ruler, w - right, height - ruler);
    ctx.fillStyle = rgba(T.accent, 0.11);
    ctx.fillRect(left, ruler, right - left, height - ruler);
    for (const [x, side, fade] of [[x0, 1, reverse ? fadeOut : fadeIn], [x1, -1, reverse ? fadeIn : fadeOut]]) {
      ctx.fillStyle = T.accent;
      const marker = Math.min(w - 1, Math.round(x));
      if (x >= 0 && x <= w) {
        ctx.fillRect(marker, ruler, 1, height - ruler);
        ctx.beginPath();
        ctx.moveTo(marker, ruler);
        ctx.lineTo(marker + side * 10, ruler);
        ctx.lineTo(marker, ruler + 11);
        ctx.fill();
      }
      if (fade) {
        const dx = side * (xOf(fade) - xOf(0));
        ctx.beginPath();
        ctx.strokeStyle = T.accent;
        ctx.lineWidth = 1.5;
        for (let t = 0; t <= 32; t++) {
          const y = ruler + 2 + (height - ruler - 4) * (1 + Math.cos(Math.PI * t / 32)) / 2;
          ctx.lineTo(x + dx * t / 32, y);
        }
        ctx.stroke();
      }
    }
  }

  function view(left, size) {
    size = clamp(Math.round(size), Math.min(length, 8), length);
    lo = clamp(Math.round(left), 0, length - size);
    hi = lo + size;
    background = false;
    draw();
  }
  function zoom(factor, anchor = 0.5) {
    const size = (hi - lo) * factor;
    view(lo + anchor * (hi - lo - size), size);
  }
  function fit(selection) {
    const { start, end } = read();
    if (!selection) view(0, length);
    else {
      const pad = Math.round((end - start) * 0.05);
      view(start - pad, end - start + pad * 2);
    }
  }
  function hit(e) {
    const { start, end } = read();
    const x = fraction(e) * w;
    const left = Math.abs(x - xOf(start)), right = Math.abs(x - xOf(end));
    if (e.shiftKey && x >= xOf(start) && x <= xOf(end)) return 'move';
    if (Math.min(left, right) <= 8) return left < right ? 'start' : 'end';
    return 'new';
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const { before, mode, frame } = drag;
    let { start, end } = before;
    const now = at(e, mode !== 'move');
    if (mode === 'move') {
      const delta = clamp(now - frame, -start, length - end);
      start += delta; end += delta;
    } else if (mode === 'start') start = Math.min(now, end - 1);
    else if (mode === 'end') end = Math.max(start + 1, now);
    else {
      if (now === frame) return;
      start = Math.min(now, frame);
      end = Math.max(now, frame);
    }
    change({ ...before, start, end }, true);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const mode = hit(e);
    drag = { id: e.pointerId, mode, frame: at(e, mode !== 'move'), before: read() };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) move(e);
    else {
      const mode = hit(e);
      canvas.style.cursor = mode === 'new' ? 'crosshair' : mode === 'move' ? 'move' : 'ew-resize';
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    if (drag.frame !== at(e, drag.mode !== 'move')) move(e);
    const before = drag.before;
    drag = null;
    commit(before);
  });
  const cancel = (e) => {
    if (drag?.id !== e.pointerId) return;
    const { before } = drag;
    drag = null;
    change(before, true);
  };
  for (const event of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(event, cancel);
  canvas.addEventListener('dblclick', () => change({ start: 0, end: length }));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (drag) return;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) view(lo + Math.sign(e.deltaX || e.deltaY) * (hi - lo) * 0.12, hi - lo);
    else zoom(e.deltaY < 0 ? 0.7 : 1 / 0.7, fraction(e));
  }, { passive: false });
  const pan = (e) => {
    if (panning?.id === e.pointerId) view(fraction(e) * length - panning.anchor, hi - lo);
  };
  overview.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || panning) return;
    e.preventDefault();
    overview.setPointerCapture(e.pointerId);
    const frame = fraction(e) * length;
    panning = { id: e.pointerId, anchor: frame >= lo && frame < hi ? frame - lo : (hi - lo) / 2 };
    pan(e);
  });
  overview.addEventListener('pointermove', pan);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    overview.addEventListener(type, (e) => { if (e.pointerId === panning?.id) panning = null; });
  }
  const observe = new ResizeObserver(draw);
  observe.observe(canvas);
  const off = appearance.on('change', () => { background = strip = false; draw(); });
  return {
    el, draw, fit, zoom,
    position(frame) {
      cursor.hidden = frame == null || frame < lo || frame >= hi;
      if (!cursor.hidden) cursor.style.left = xOf(frame) + 'px';
    },
    dispose() { observe.disconnect(); off(); },
  };
}
