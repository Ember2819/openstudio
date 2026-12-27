import { h, noteName, clamp, rgba } from '../util.js';
import { PARAM_META } from '../audio/instruments.js';
import { drawSampleWave } from './peaks.js';
import { T } from '../theme.js';

const trimPair = { start: 'end', end: 'start', loopStart: 'loopEnd', loopEnd: 'loopStart' };

/** Both knob and waveform edits use the same minimum gap. */
export function samplerValue(params, key, value, frames) {
  const pair = trimPair[key];
  if (!pair) return value;
  const meta = PARAM_META.sampler.find((m) => m.key === key);
  const gap = 1 / Math.max(1, frames || 44100);
  const next = key === 'start' || key === 'loopStart'
    ? Math.min(value, params[pair] - gap)
    : Math.max(value, params[pair] + gap);
  return clamp(next, meta.min, meta.max);
}

export function samplerWave(app, ch, sample, setSlices) {
  const { store, engine } = app;
  const canvas = h('canvas', {
    class: 'cs-wave', role: 'img', 'aria-label': 'Sampler waveform',
    'data-hint': 'Top handles trim · Bottom handles loop · Click to audition · With slices, double-click to split and right-click a line to merge',
  });
  let drag, queued;
  const width = () => canvas.clientWidth;
  const pct = (e) => {
    const r = canvas.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1);
  };
  function marker(e) {
    const p = ch.params, x = pct(e);
    const bottom = e.clientY - canvas.getBoundingClientRect().top > canvas.clientHeight / 2;
    const points = ch.slices?.length
      ? ch.slices.map((f, i) => [i, f]).slice(1)
      : (bottom && p.loop ? ['loopStart', 'loopEnd'] : ['start', 'end']).map((key) => [key, p[key]]);
    let closest = null, distance = 10;
    for (const [key, fraction] of points) {
      const d = Math.abs(fraction - x) * width();
      if (d < distance) { closest = key; distance = d; }
    }
    return closest;
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!sample?.buffer || e.button !== 0 || drag) return;
    e.preventDefault();
    const key = marker(e);
    if (key != null) {
      canvas.setPointerCapture(e.pointerId);
      drag = { key, id: e.pointerId, changed: false };
    } else {
      const f = pct(e);
      let i = 0;
      while (i + 1 < ch.slices?.length && ch.slices[i + 1] <= f) i++;
      engine.preview(ch, (ch.rootPitch ?? 60) + i, 0.85, 1.2);
    }
  });
  function move(e) {
    if (!drag) { canvas.style.cursor = sample?.buffer && marker(e) != null ? 'ew-resize' : 'pointer'; return; }
    if (e.pointerId !== drag.id || store.channel(ch.id) !== ch) return;
    const { key } = drag;
    const frames = sample.buffer.length;
    const f = Math.round(pct(e) * frames) / frames;
    const slice = typeof key === 'number';
    const obj = slice ? ch.slices : ch.params;
    let value;
    if (slice) {
      const lo = obj[key - 1] + 1 / frames;
      const hi = (obj[key + 1] ?? 1) - 1 / frames;
      if (hi < lo) return;
      value = clamp(f, lo, hi);
    } else value = samplerValue(obj, key, f, frames);
    if (obj[key] === value) return;
    if (!drag.changed) store.checkpoint();
    drag.changed = true;
    obj[key] = value;
    store.dirty = true;
    store.emit('channelParams', ch.id);
    refresh();
  }
  canvas.addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, (e) => {
    if (drag?.id !== e.pointerId) return;
    if (type === 'pointerup' && drag.changed) move(e);
    drag = null;
    refresh();
  });
  canvas.addEventListener('dblclick', (e) => {
    if (!ch.slices?.length || !sample?.buffer) return;
    const size = sample.buffer.length;
    const x = Math.round(pct(e) * size) / size;
    if (x >= 1 || ch.slices.some((f) => Math.abs(x - f) < 1 / size)) return;
    setSlices(ch, [...ch.slices, x].sort((a, b) => a - b));
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const hit = marker(e);
    if (typeof hit === 'number') setSlices(ch, ch.slices.filter((_, i) => i !== hit));
  });

  function draw() {
    queued = null;
    const w = width(), h = canvas.clientHeight;
    if (!w || !h || !canvas.isConnected) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = T.waveBg;
    ctx.fillRect(0, 0, w, h);
    const label = (text, x, y, color = T.text) => {
      ctx.fillStyle = color;
      ctx.font = '10px "Noto Sans Mono", monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y);
    };
    if (!sample?.buffer) {
      label(!sample ? 'Drop a sample here' : sample.decoding ? 'Decoding…' : 'Sample unavailable', 12, h / 2);
      return;
    }
    const p = ch.params;
    const sliced = !!ch.slices?.length;
    const loop = !sliced && p.loop;
    const top = 18, bottom = loop ? h - 18 : h - 3;
    ctx.fillStyle = T.gridLineBeat;
    ctx.fillRect(0, Math.floor((top + bottom) / 2), w, 1);
    ctx.fillStyle = ch.color;
    drawSampleWave(ctx, sample.buffer, w, bottom - top, { top, reverse: p.reverse });
    if (sliced) {
      let after = -1;
      for (let i = 0; i < ch.slices.length; i++) {
        const x = Math.round(ch.slices[i] * w);
        ctx.fillStyle = T.accent;
        ctx.fillRect(x, 0, 1, h);
        if (x < after) continue;
        label(noteName(ch.rootPitch + i), x + 4, 9);
        after = x + 31;
      }
      return;
    }
    const x0 = Math.round(p.start * w), x1 = Math.round(p.end * w);
    ctx.fillStyle = rgba(T.waveBg, 0.7);
    ctx.fillRect(0, top, x0, h - top);
    ctx.fillRect(x1, top, w - x1, h - top);
    function handle(key, left, text, isLoop = false) {
      const color = isLoop ? T.playhead : T.accent;
      const x = clamp(Math.round(p[key] * w), 0, w - 1);
      const y = isLoop ? h - 1 : 0;
      const sign = left ? 1 : -1;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, (isLoop ? -1 : 1) * h);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 10 * sign, y);
      ctx.lineTo(x, y + (isLoop ? -11 : 11));
      ctx.closePath();
      ctx.fill();
      const readout = drag?.key === key ? Math.round(p[key] * sample.buffer.length) + ' f' : text;
      const offset = left ? 12 : -12 - readout.length * 6;
      if (drag?.key === key || (isLoop ? p.loopEnd - p.loopStart : p.end - p.start) * w >= 130) {
        label(readout, clamp(x + offset, 1, w - readout.length * 6 - 2), isLoop ? h - 9 : 9, color);
      }
    }
    handle('start', true, 'In');
    handle('end', false, 'Out');
    if (loop) {
      ctx.fillStyle = rgba(T.playhead, 0.1);
      ctx.fillRect(p.loopStart * w, bottom, (p.loopEnd - p.loopStart) * w, h - bottom);
      handle('loopStart', true, 'Loop in', true);
      handle('loopEnd', false, 'Loop out', true);
    }
  }
  function refresh() {
    queued ??= requestAnimationFrame(draw);
  }
  // ResizeObserver already runs before paint. Queueing another frame
  // here stretches the previous bitmap across the new dimensions.
  const observer = new ResizeObserver(() => {
    if (queued != null) cancelAnimationFrame(queued);
    draw();
  });
  observer.observe(canvas);
  return {
    canvas, refresh,
    dispose() { observer.disconnect(); if (queued != null) cancelAnimationFrame(queued); },
  };
}
