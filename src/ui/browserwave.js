import { clamp, h } from '../util.js';
import { formatDuration } from '../musicaltime.js';
import { appearance, T } from '../theme.js';
import { drawSampleWave } from './peaks.js';

/** Keep the expensive waveform off the playhead animation path. */
export function browserWave(seek, toggle, stop) {
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const progress = h('i');
  const el = h('div', {
    class: 'br-wave', tabIndex: 0, role: 'slider', 'aria-label': 'Sample position',
    'aria-valuemin': 0, 'aria-valuemax': 0, 'aria-valuenow': 0,
    'data-hint': 'Click or drag to play from here · Arrow keys to seek · Space to play or stop',
  }, canvas, progress);
  let buffer, pointer, frame, pending, last;
  const duration = () => buffer?.duration ?? 0;
  function draw() {
    const width = el.clientWidth, height = el.clientHeight;
    if (!buffer || !width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    const channels = Math.min(2, buffer.numberOfChannels);
    const band = canvas.height / channels;
    for (let i = 0; i < channels; i++) {
      ctx.fillStyle = T.gridLineBeat;
      ctx.fillRect(0, Math.round(band * (i + 0.5)), canvas.width, scale);
      ctx.fillStyle = T.green;
      drawSampleWave(ctx, buffer, canvas.width, band, { top: i * band, channel: i });
    }
  }
  function position(seconds) {
    progress.style.width = (duration() ? 100 * seconds / duration() : 0) + '%';
    const at = Math.round(seconds * 100) / 100;
    if (el.getAttribute('aria-valuenow') !== String(at)) {
      el.setAttribute('aria-valuenow', String(at));
      el.setAttribute('aria-valuetext', formatDuration(at) + ' of ' + formatDuration(duration()));
    }
  }
  function cancel() {
    cancelAnimationFrame(frame);
    frame = pointer = null;
  }
  function set(next) {
    cancel();
    buffer = next;
    el.setAttribute('aria-valuemax', String(Math.ceil(duration() * 100) / 100));
    el.setAttribute('aria-valuetext', '0:00.00 of ' + formatDuration(duration()));
    position(0);
    if (next) draw();
    else canvas.width = 1;
  }
  function time(e) {
    const rect = el.getBoundingClientRect();
    return duration() * clamp((e.clientX - rect.left) / rect.width, 0, 1);
  }
  el.addEventListener('pointerdown', (e) => {
    if (!buffer || e.button !== 0 || pointer != null) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    seek(last = time(e));
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    pending = time(e);
    if (!frame) frame = requestAnimationFrame(() => { frame = null; seek(last = pending); });
  });
  function end(e) {
    if (pointer !== e.pointerId) return;
    cancelAnimationFrame(frame);
    frame = pointer = null;
    if (e.type === 'pointerup') {
      const at = time(e);
      if (at !== last) seek(at);
    }
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, end);
  el.addEventListener('keydown', (e) => {
    if (!buffer || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 1 : Math.min(0.1, duration() / 20);
    const deltas = { ArrowLeft: -step, ArrowRight: step, ArrowDown: -step, ArrowUp: step, PageDown: -duration() / 10, PageUp: duration() / 10 };
    if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(duration() - Math.min(1, duration() / 10));
    else if (Object.hasOwn(deltas, e.key)) seek(Number(el.getAttribute('aria-valuenow')) + deltas[e.key]);
    else if (e.key === 'Escape') stop();
    else if (e.key === ' ' || e.key === 'Enter') { if (!e.repeat) toggle(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  new ResizeObserver(draw).observe(el);
  appearance.on('change', draw);
  return { el, set, position, cancel };
}
