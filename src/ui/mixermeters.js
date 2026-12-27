import { h, fmtDb } from '../util.js';
import { T, appearance } from '../theme.js';
import { stripId } from '../mixerorder.js';
import { meterState, stepMeter, meterQuiet, meterFrame, METER_FRAME } from './mixerlogic.js';

const METER_W = 16;
const ZERO = [0, 0];

export function createMixerMeters(app, win, strips) {
  const { store, engine } = app;

  // Preserve readings by insert identity, independently of which controls
  // are mounted. A never-visited bus can still light its clip indicator.
  const signals = new Map();
  function signal(i) {
    const id = stripId(store.project, i);
    if (!signals.has(id)) signals.set(id, meterState());
    return signals.get(id);
  }

  function showPeak(s) {
    if (s.shownPeak === s.signal.peak) return;
    s.shownPeak = s.signal.peak;
    const value = s.signal.peak > 0.00001 ? fmtDb(s.signal.peak) : '−∞';
    s.readout.textContent = value;
    s.readout.setAttribute('aria-label', `${s.i ? 'Insert ' + s.i : 'Master'} peak ${value} dB, reset`);
    s.readout.classList.toggle('hot', s.signal.clip);
  }

  function clearPeak(value) {
    value.clip = false;
    value.hold = [0, 0];
    value.peak = 0;
  }

  function refreshPeak(s) {
    showPeak(s);
    if (s.mh && meterFrame(s.signal, s.mh, s.meter.height, s.frame)) drawMeter(s);
  }

  function make(i) {
    const meter = h('canvas', { class: 'mx-meter', 'data-hint': 'Stereo level with peak hold · click to reset peaks' });
    const readout = h('button', { class: 'mx-peak', 'data-hint': 'Highest peak in dB · click to reset' });
    const s = { i, meter, readout, ctx: null, mh: 0, dpr: 0, frame: new Array(METER_FRAME).fill(NaN) };
    for (const el of [meter, readout]) el.addEventListener('click', () => { clearPeak(s.signal); refreshPeak(s); });
    return s;
  }

  function attach(s) {
    s.signal = signal(s.i);
    s.frame.fill(NaN);
    showPeak(s);
  }

  function restore(history) {
    if (!history) signals.clear();
    strips.forEach(attach);
  }

  function resetAll() {
    signals.forEach(clearPeak);
    strips.forEach(refreshPeak);
  }

  // The canvases stretch with the window, so match their backing store to the laid-out size. Read every height first,
  // then write: interleaving the two would force a layout per strip.
  let sizeRaf = 0;
  const scheduleSize = () => { if (!sizeRaf) sizeRaf = requestAnimationFrame(() => { sizeRaf = 0; sizeMeters(); }); };
  function sizeMeters() {
    if (!win.visible) return;
    const dpr = window.devicePixelRatio || 1;
    const heights = strips.map((s) => s.meter.clientHeight);
    strips.forEach((s, k) => {
      const hh = heights[k];
      if (!hh || (s.mh === hh && s.dpr === dpr)) return;
      s.mh = hh;
      s.dpr = dpr;
      s.meter.width = Math.round(METER_W * dpr);
      s.meter.height = Math.round(hh * dpr);
      s.ctx ||= s.meter.getContext('2d');
      s.frame.fill(NaN);
      meterFrame(s.signal, s.mh, s.meter.height, s.frame);
      drawMeter(s);
    });
  }

  // The meter's background and its fully lit bars are drawn once per size and theme, shared by every strip; a frame
  // then copies the lit part of each bar over the background instead of painting gradients and scanlines again.
  const layers = new Map();
  appearance.on('change', () => {
    layers.clear();
    strips.forEach((s) => { s.frame.fill(NaN); if (s.ctx && meterFrame(s.signal, s.mh, s.meter.height, s.frame)) drawMeter(s); });
  });
  function meterLayers(cssH, dpr, devW, devH) {
    const key = `${cssH}@${dpr}`;
    let l = layers.get(key);
    if (l) return l;
    if (layers.size >= 4) layers.delete(layers.keys().next().value); // resizing the window passes through many heights
    const bw = (METER_W - 3) / 2;
    const make = (lit) => {
      const c = document.createElement('canvas');
      c.width = devW;
      c.height = devH;
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = T.meterBg;
      ctx.fillRect(0, 0, METER_W, cssH);
      for (let b = 0; b < 2; b++) {
        const x = 1 + b * (bw + 1);
        if (lit) {
          const grad = ctx.createLinearGradient(0, cssH, 0, 0);
          grad.addColorStop(0, T.meter1); grad.addColorStop(0.65, T.meter2); grad.addColorStop(0.88, T.meter3); grad.addColorStop(1, T.meter4);
          ctx.fillStyle = grad;
          ctx.fillRect(x, 0, bw, cssH);
        }
        ctx.fillStyle = 'rgba(0,0,0,.35)';
        for (let y = 0; y < cssH; y += 3) ctx.fillRect(x, y, bw, 1);
      }
      return c;
    };
    // each bar's columns in device pixels; neighbours never share one
    const cols = [0, 1].map((b) => {
      const x0 = Math.floor((1 + b * (bw + 1)) * dpr);
      return [x0, Math.ceil((1 + b * (bw + 1) + bw) * dpr) - x0];
    });
    l = { bg: make(false), lit: make(true), cols, bw };
    layers.set(key, l);
    return l;
  }

  function drawMeter(s) {
    const ctx = s.ctx;
    if (!ctx || !s.mh) return;
    const dpr = s.dpr;
    const W = s.meter.width;
    const H = s.meter.height;
    const { bg, lit, cols, bw } = meterLayers(s.mh, dpr, W, H);
    const f = s.frame;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bg, 0, 0);
    for (let c = 0; c < 2; c++) {
      const [x, w] = cols[c];
      const litH = f[c];
      if (litH > 0) ctx.drawImage(lit, x, H - litH, w, litH, x, H - litH, w, litH);
      if (f[2 + c] >= 0) {
        ctx.fillStyle = f[4 + c] ? T.meter4 : T.text;
        ctx.fillRect((1 + c * (bw + 1)) * dpr, f[2 + c] * dpr, bw * dpr, 2 * dpr);
      }
    }
    // clip indicator: latched until the meter is clicked
    if (f[6]) { ctx.fillStyle = T.meter4; ctx.fillRect(0, 0, W, 4 * dpr); }
  }

  let tick = 0;
  function update(fed) {
    if (!win.visible || !strips.length) return;
    tick++;
    const now = performance.now();
    const sel = store.project.selected.mixer;
    const monitor = app.recorder?.monitorTrack;
    for (const i of fed) {
      if (!strips[i] && ((tick + i) & 1)) stepMeter(signal(i), engine.readLevels(i), now);
    }
    strips.forEach((s) => {
      const live = s.active || s.i === sel || s.i === monitor;
      if (!s.onScreen || !s.mh) {
        // out of view: no drawing, and the levels are read every other frame, enough to latch peaks and clips
        if (live && ((tick + s.i) & 1)) stepMeter(s.signal, engine.readLevels(s.i), now);
        return;
      }
      if (live) { stepMeter(s.signal, engine.readLevels(s.i), now); showPeak(s); }
      else {
        // nothing feeds it: drop the bars, let the hold fall, and stop once the canvas shows nothing
        if (meterQuiet(s.signal) && s.frame[0] === 0 && s.frame[1] === 0 && s.frame[2] === -1 && s.frame[3] === -1) return;
        s.signal.level[0] = s.signal.level[1] = 0;
        stepMeter(s.signal, ZERO, now);
      }
      if (meterFrame(s.signal, s.mh, s.meter.height, s.frame)) drawMeter(s);
    });
  }

  return { make, attach, restore, scheduleSize, sizeMeters, update, resetAll };
}
