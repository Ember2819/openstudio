import { clamp, h, isBlackKey, noteName } from '../util.js';
import { lowVelocity, highVelocity, atZone } from '../zoneedit.js';
import { pickZones } from '../audio/zones.js';
import { T, alpha, mix } from '../theme.js';
import { readableInk } from './clipcolors.js';

// Use one semitone per column and one MIDI velocity per row in both views.
// The preview keyboard occupies the same columns as the rectangles above it.
function layout(canvas, small, first, count) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const left = small ? 0 : 31;
  const base = h - (small ? 10 : 46);
  const step = (w - left) / count;
  const x = (k) => left + (k - first) * step;
  const y = (v) => (128 - v) * base / 128;
  const bounds = (z) => ({ l: x(z.lo), r: x(z.hi + 1), t: y(highVelocity(z) + 1), b: y(lowVelocity(z)) });
  return { w, h, base, bottom: small ? h : h - 16, left, step, x, y, bounds, first, count };
}

function draw(ctx, g, small, { zones, index, color }, cursor) {
  const { w, h, left, base, bottom, x, y, first, count, step } = g;
  const rect = (ink, l, t, width, height) => {
    ctx.fillStyle = ink;
    ctx.fillRect(l, t, width, height);
  };
  const label = (ink, value, l, m) => {
    ctx.fillStyle = ink;
    ctx.fillText(value, l, m);
  };
  ctx.textBaseline = 'middle';
  ctx.font = (small ? '10px' : '11px') + ' "Noto Sans Mono", monospace';
  rect(T.gridRowWhite, 0, 0, w, h);
  if (!small) {
    rect(T.waveBg, 0, 0, left, h);
    for (const v of [127, 96, 64, 32, 0]) {
      const line = y(v);
      label(T.textDim, String(v).padStart(3), 5, clamp(line, 8, base - 8));
      if (v !== 127) rect(T.gridLineBeat, left, Math.round(line), w - left, 1);
    }
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, 0, w - left, base);
  ctx.clip();
  for (let k = first; k < first + count; k++) {
    if (isBlackKey(k)) rect(T.gridShade, x(k), 0, step, base);
    if (k % 12 === 0) rect(T.gridLineBar, Math.round(x(k)), 0, 1, base);
  }
  function block(z, i) {
    const { l, r, t, b } = g.bounds(z);
    if (l >= w || r <= left) return;
    const selected = index === i;
    const ink = selected ? T.accent : color;
    const bg = mix(T.gridRowWhite, ink, selected ? 0.8 : i % 2 ? 0.23 : 0.31);
    const border = readableInk(bg, ink, 1.5);
    const text = readableInk(bg, selected ? T.accentInk : T.text);
    const height = Math.max(1, b - t - 1);
    const width = Math.max(1, r - l - 1);
    rect(bg, l + 0.5, t + 0.5, width, height);
    rect(border, l + 0.5, t + 0.5, width, selected ? 2 : 1);
    if (!small) rect(alpha(text, 0.35), Math.floor(l), t, 1, height);
    const root = Math.floor(x(z.root) + step / 2);
    if (!small && z.lo <= z.root && z.hi >= z.root && height > 15) {
      rect(alpha(text, 0.65), root - 1, t + 1, 3, Math.min(6, height / 4));
      rect(alpha(text, 0.25), root, b - Math.min(8, height / 4), 1, Math.min(8, height / 4));
    }
    if (width > 23 && height > (small ? 11 : 18)) {
      const name = noteName(z.root);
      const tx = (Math.max(left, l) + Math.min(w, r) - ctx.measureText(name).width) / 2;
      if (tx > Math.max(left, l)) label(text, name, Math.round(tx), Math.round((t + b) / 2));
    }
    if (selected) {
      const grip = Math.min(7, width, height);
      for (const xx of [l, r - grip]) {
        for (const yy of [t, b - grip]) rect(text, xx, yy, grip, grip);
      }
    }
  }
  zones.forEach((z, i) => { if (i !== index) block(z, i); });
  if (zones[index]) block(zones[index], index);
  if (!small) {
    for (let k = first; k < first + count; k++) {
      if (isBlackKey(k)) rect(alpha(T.textBright, 0.043), x(k), 0, step, base);
      if (k % 12 === 0) rect(alpha(T.textBright, 0.12), Math.floor(x(k)), 0, 1, base);
    }
    for (const v of [32, 64, 96]) rect(alpha(T.textBright, 0.105), left, Math.floor(y(v)), w - left, 1);
  }
  if (cursor) {
    rect(alpha(T.textBright, 0.19), x(cursor.key), 0, step, base);
    rect(alpha(T.textBright, 0.6), left, Math.floor(y(cursor.velocity)), w - left, 1);
  }
  ctx.restore();

  const keyHeight = bottom - base;
  const blackH = Math.round(keyHeight * 0.62);
  const root = zones[index]?.root;
  rect(T.keyWhiteA, left, base, w - left, keyHeight);
  if (!small) {
    rect(T.waveBg, left, bottom, w - left, h - bottom);
    ctx.font = '10px "Noto Sans Mono", monospace';
  }
  for (let k = first; k < first + count; k++) {
    const black = isBlackKey(k);
    const down = cursor?.key === k;
    const active = k === root || down;
    const pos = x(k);
    if (black || active) rect(down ? T.green : active ? T.accent : T.keyBlackA, pos, base, step, black ? blackH : keyHeight);
    const border = Math.round(black ? pos + step / 2 : pos);
    if (black || !isBlackKey(k - 1)) rect(T.keyLine, border, black ? base + blackH : base, 1, black ? keyHeight - blackH : keyHeight);
    if (!small && k % 12 === 0 && pos + 19 <= w) {
      rect(T.gridLineBar, Math.round(pos), bottom, 1, 5);
      label(T.textDim, noteName(k), Math.round(pos + 3), h - 8);
    }
  }
}

export function zoneMap(canvas, read, small = false) {
  const ctx = canvas.getContext('2d');
  let first = 0, count = 128, cursor = null, frame;

  function paint() {
    frame = null;
    if (!canvas.isConnected || !canvas.clientWidth || !canvas.clientHeight) return;
    const g = layout(canvas, small, first, count);
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(g.w * dpr), height = Math.round(g.h * dpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, g, small, read(), cursor);
  }
  function refresh() { frame ??= requestAnimationFrame(paint); }
  function position(e) {
    const g = layout(canvas, small, first, count);
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left - canvas.clientLeft;
    const py = e.clientY - rect.top - canvas.clientTop;
    const key = clamp(Math.floor(first + (px - g.left) / g.step), first, first + count - 1);
    const keyboard = py >= g.base;
    const velocity = keyboard ? (small ? 102 : clamp(Math.round(127 * (py - g.base) / (g.bottom - g.base)), 1, 127))
      : clamp(127 - Math.floor(py / g.base * 128), 0, 127);
    const { zones, index } = read();
    const hit = atZone(zones, key, velocity, index);
    let handle = '';
    if (!small && !keyboard && index === hit && index >= 0) {
      const { l, r, t, b } = g.bounds(zones[hit]);
      const a = Math.min(7, (r - l) / 3), d = Math.min(7, (b - t) / 3);
      const side = px - l < a ? 'w' : r - px < a ? 'e' : '';
      const edge = py - t < d ? 'n' : b - py < d ? 's' : '';
      handle = edge + side || 'move';
    }
    return { px, py, key, velocity, keyboard, hit, handle, step: g.step, base: g.base };
  }
  function zoom(length, center) {
    count = clamp(length, 12, 128);
    first = clamp(Math.round(center - count / 2), 0, 128 - count);
    cursor = null;
    refresh();
  }
  function pan(n) {
    first = clamp(first + n, 0, 128 - count);
    refresh();
  }
  function point(p) { cursor = p; refresh(); }
  const observer = new ResizeObserver(refresh);
  observer.observe(canvas);
  return {
    position, point, refresh, zoom, pan,
    get first() { return first; },
    get count() { return count; },
    dispose() { observer.disconnect(); if (frame != null) cancelAnimationFrame(frame); },
  };
}

/** Discard late decodes when the user moves on to another layer or closes the editor. */
export function zonePreview({ store, engine }, ch) {
  let voice, ticket = 0;
  function stop() {
    ticket++;
    engine.stopPreview(voice);
    voice = null;
  }
  async function play(zones, key, velocity) {
    stop();
    const requested = ticket;
    const vel = Math.max(1, velocity) / 127;
    const hits = pickZones(zones, key, vel);
    const ids = [...new Set(hits.map((z) => z.sampleId))];
    if (ids.some((id) => !store.samples.get(id)?.buffer)) await Promise.all(ids.map((id) => engine.ensureSample(id)));
    if (requested !== ticket || store.channel(ch.id) !== ch) return;
    voice = engine.preview({ ...ch, zones }, key, vel, 1.2);
  }
  return { play, stop };
}

export function zoneStrip(app, ch, edit) {
  const canvas = h('canvas', { class: 'cs-keymap', tabIndex: 0, role: 'group',
    'aria-label': 'Sampler keyboard. Arrows change pitch and velocity, Space plays, Enter edits.',
    'data-hint': 'Click to play · double-click or right-click a layer to edit the map · Shift-drop to add samples' });
  const map = zoneMap(canvas, () => ({ zones: ch.zones, color: ch.color, index: -1 }), true);
  const preview = zonePreview(app, ch);
  let key = ch.zones[0].root, velocity = 102;
  const open = (i) => { preview.stop(); edit(i < 0 ? 0 : i); };
  const update = () => {
    map.point({ key, velocity });
    canvas.dataset.hint = `${noteName(key)} · Velocity ${velocity} · Double-click to edit the map`;
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    ({ key, velocity } = map.position(e));
    update();
    preview.play(ch.zones, key, velocity);
  });
  canvas.addEventListener('pointerleave', () => map.point(null));
  canvas.addEventListener('blur', () => map.point(null));
  for (const event of ['contextmenu', 'dblclick']) {
    canvas.addEventListener(event, (e) => { e.preventDefault(); open(map.position(e).hit); });
  }
  canvas.addEventListener('keydown', (e) => {
    switch (e.key) {
      case 'ArrowLeft': key = Math.max(0, key - (e.shiftKey ? 12 : 1)); break;
      case 'ArrowRight': key = Math.min(127, key + (e.shiftKey ? 12 : 1)); break;
      case 'ArrowDown': velocity = Math.max(1, velocity - (e.shiftKey ? 10 : 1)); break;
      case 'ArrowUp': velocity = Math.min(127, velocity + (e.shiftKey ? 10 : 1)); break;
      case ' ': preview.play(ch.zones, key, velocity); break;
      case 'Enter': open(atZone(ch.zones, key, velocity)); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    update();
  });
  return { canvas, dispose() { map.dispose(); preview.stop(); } };
}
