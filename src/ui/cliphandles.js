import { clamp, h, gainToDb } from '../util.js';
import { FADE_KEYS, clearFade, crossfade, crossfadePair, setFade } from '../audio/clipfades.js';
import { clipGain } from '../audio/clipgain.js';
import { clipLevels } from '../audio/clipnormalize.js';
import { audioEnd, fixCrossfade, overlapLayout } from '../audio/crossfades.js';
import { fadeSeconds, audibleEnd } from '../audio/cliptime.js';
import { watchProject } from '../projectio.js';
import { drawEnvelope, envelopeHit, envelopeView, fadeName, handleLabel, SHAPES } from './clipenvelope.js';
import { icon } from './icons.js';
import { hint } from './knob.js';
import { showMenu, showMenuBelow } from './menu.js';
import { snapRound } from './snap.js';
import { formDialog } from './dialog.js';
import { showToast } from './toast.js';

const otherSide = (key) => key === 'fadeIn' ? 'fadeOut' : 'fadeIn';
const near = (a, b) => Math.abs(a - b) < 1e-6;

export function createClipHandles(app, S, invalidate) {
  const { store, transport } = app;
  const clips = () => store.project.playlist.clips;
  let revision, cached;
  const layout = () => {
    if (revision !== store.rev) {
      revision = store.rev;
      cached = overlapLayout(store, transport.songTempo);
    }
    return cached;
  };
  const shown = (c) => layout().effective.get(c) ?? c;
  const selection = () => clips().filter((c) => c.type === 'audio' && S.selection.has(c.id));
  const settings = { show: true, snap: true, preview: true };
  let hover, copiedGain, copiedFade;
  try {
    const saved = JSON.parse(localStorage.getItem('openstudio.clipHandles'));
    for (const key in settings) if (typeof saved?.[key] === 'boolean') settings[key] = saved[key];
  } catch { /* use defaults */ }
  function refresh() {
    button.classList.toggle('on', settings.show);
    button.setAttribute('aria-pressed', String(settings.show));
  }
  function toggle(key = 'show') {
    settings[key] = !settings[key];
    try { localStorage.setItem('openstudio.clipHandles', JSON.stringify(settings)); } catch { /* session only */ }
    clear();
    refresh();
    invalidate();
  }
  const button = h('button', {
    class: 'tbtn pl-fades', 'aria-label': 'Show fade and gain controls',
    'data-hint': 'Show fade and gain controls (Shift+F) · Right-click for options',
    onClick: () => toggle(),
    onContextMenu: (e) => {
      e.preventDefault();
      const views = [
        ['show', 'Show fade and gain controls'], ['snap', 'Snap fades to grid'], ['preview', 'Show level changes in waveforms'],
      ].map(([key, label]) => ({ label, checked: settings[key], action: () => toggle(key) }));
      const pl = store.project.playlist;
      showMenuBelow(button, [...views, { separator: true }, {
        label: 'Automatic crossfades in this project', checked: !!pl.autoCrossfades, action: () => {
          if (pl !== store.project.playlist) return;
          store.transaction(() => {
            if (pl.autoCrossfades) delete pl.autoCrossfades;
            else pl.autoCrossfades = true;
          });
          store.emit('playlist');
        },
      }]);
    },
  }, icon('fades'));
  refresh();
  const controls = () => settings.show && (S.tool === 'draw' || S.tool === 'paint');
  function view(c, x, w, height, viewport) {
    const map = transport.songTempo;
    return envelopeView(shown(c), store.samples.get(c.sampleId)?.buffer, 15 / store.project.bpm, map.varies ? map : null, x, w, height, viewport);
  }
  function draw(ctx, c, x, y, width, height, viewport, colors, drag) {
    const h = drag?.type === 'handle' ? drag : hover;
    const px = width / c.len;
    const pos = (step) => x + (step - c.start) * px;
    const overlaps = layout().behind.get(c)?.map(({ back, start, end }) => ({
      view: view(back, pos(back.start), back.len * px, height, viewport),
      from: pos(start), to: pos(end), edge: start === c.start ? pos(end) - 0.5 : pos(start) + 0.5,
    }));
    drawEnvelope(ctx, view(c, x, width, height, viewport), y, colors, {
      overlaps, controls: controls(), preview: settings.preview, active: h?.c === c ? h : null,
    });
  }
  function pick(c, x, y, width, height, viewport, point) {
    if (c?.type !== 'audio' || !controls()) return null;
    const v = view(c, x, width, height, viewport);
    const h = envelopeHit(v, point.x - x, point.y - y);
    return h && { ...h, c, label: handleLabel(v.clip, h, v.fades) };
  }
  function clear() {
    if (hover) { hover = null; hint.clear(); invalidate(); }
  }
  function point(h) {
    if (!h) { clear(); return; }
    if (hover?.c !== h.c || hover?.kind !== h.kind || hover?.key !== h.key) invalidate();
    hover = h;
    hint.set(h.label + ' · Alt-click to reset');
  }
  function edit(c, fn) {
    if (!clips().includes(c)) return;
    store.transaction(fn);
    store.emit('playlist');
    clear();
  }

  // Prefer the two explicitly selected recordings (even across tracks).
  // Otherwise infer a partner only for an unambiguous overlap on this lane.
  function partner(c, key) {
    const sel = selection();
    const end = audioEnd(store, transport.songTempo);
    const candidates = sel.includes(c) && sel.length === 2 ? sel : clips().filter((v) => v.track === c.track);
    let found;
    for (const v of candidates) {
      const pair = crossfadePair(c, v, end);
      if (!pair || (key === 'fadeIn' ? pair.right : pair.left) !== c) continue;
      if (found) return null;
      found = { v, pair };
    }
    return found;
  }
  function linked(c, key) {
    const auto = layout().automatic.get(c)?.[key];
    if (auto) return auto.left === c ? auto.right : auto.left;
    const match = partner(c, key);
    if (!match) return null;
    const { v, pair } = match;
    const other = otherSide(key);
    if (c[key + 'Range'] || v[other + 'Range'] || !near(c[key], pair.overlap) || !near(v[other], pair.overlap) ||
        (c[key + 'Curve'] || 'linear') !== (v[other + 'Curve'] || 'linear') ||
        !near(c[key + 'Tension'] || 0, -(v[other + 'Tension'] || 0))) return null;
    return v;
  }
  function crossItem(c, key) {
    const match = partner(c, key);
    const label = key === 'fadeIn' ? 'Crossfade with previous clip' : 'Crossfade with next clip';
    return { label, disabled: !match, action: () => {
      if (match && clips().includes(match.v)) edit(c, () => crossfade(match.pair));
    } };
  }
  function reset({ c, kind, key }) {
    const v = kind === 'tension' && linked(c, key);
    edit(c, () => {
      if (kind === 'gain') delete c.gain;
      else if (kind === 'length') {
        if (layout().automatic.get(c)?.[key]) c.manualFades = true;
        clearFade(c, key);
      }
      else {
        delete c[key + 'Tension'];
        if (v) delete v[otherSide(key) + 'Tension'];
      }
    });
  }
  function begin(h, e) {
    const { c, kind, key } = h;
    if (e.button === 2) {
      clear();
      showMenu(kind === 'gain' ? gainItems(c) : fadeItems(c, key), e.clientX, e.clientY);
      return null;
    }
    if (e.altKey) { reset(h); return null; }
    hover = h;
    const peer = kind === 'tension' && linked(c, key);
    return { ...h, type: 'handle', base: { ...shown(c) }, peer, x0: e.clientX, y0: e.clientY };
  }
  function move(d, e, scale, snap, beginEdit) {
    const { c, kind, key, base, peer } = d;
    const dx = e.clientX - d.x0, dy = d.y0 - e.clientY;
    if (!d.changed && Math.abs(kind === 'length' ? dx : dy) < 2) return;
    const map = transport.songTempo;
    const end = audibleEnd(c, store.samples.get(c.sampleId)?.buffer?.duration, 0, map);
    if (kind === 'length') {
      const inward = key === 'fadeIn';
      const edge = inward ? c.start : end;
      const delta = inward ? 1 : -1;
      const at = edge + delta * Math.min(end - c.start, base[key] || 0) + dx / scale;
      const length = clamp((snapRound(at, settings.snap ? snap : 0) - edge) * delta, 0, end - c.start);
      if (near(shown(c)[key] || 0, length)) return;
      beginEdit();
      fixCrossfade(layout(), c, key);
      setFade(c, key, length, base[key + 'Curve'], base[key + 'Tension']);
    } else if (kind === 'gain') {
      const db = Math.max(-96, gainToDb(base.gain ?? 1)) + dy * (e.shiftKey ? 0.02 : 0.2);
      const gain = clipGain(Math.round(db * 10) / 10);
      if (gain === (c.gain ?? 1)) return;
      beginEdit();
      c.gain = gain;
    } else {
      const bend = key + 'Tension';
      const amount = clamp(Math.round((base[bend] || 0) * 100 + dy * (e.shiftKey ? 0.25 : 2)) / 100, -1, 1);
      if (amount === (c[bend] || 0)) return;
      beginEdit();
      fixCrossfade(layout(), c, key);
      c[bend] = amount;
      if (peer && !(e.ctrlKey || e.metaKey)) peer[otherSide(key) + 'Tension'] = -amount;
    }
    hint.set(handleLabel(c, d, fadeSeconds(c, end, 0, map)));
  }
  async function setTime(c, key) {
    const map = transport.songTempo;
    const end = audibleEnd(c, store.samples.get(c.sampleId)?.buffer?.duration, 0, map);
    const a = map.timeAt(c.start), b = map.timeAt(end);
    const ms = fadeSeconds(shown(c), end, 0, map)[key] * 1000;
    const unchanged = watchProject(store);
    const v = await formDialog(fadeName(key), [
      { key: 'ms', label: 'Length (ms)', value: +ms.toFixed(3), min: 0, max: Math.ceil((b - a) * 1000), step: 0.001 },
    ], 'Apply');
    if (!v) return;
    if (!unchanged()) { showToast('Project changed. Reopen the clip to edit it.'); return; }
    const length = key === 'fadeIn' ? map.stepAt(a + v.ms / 1000) - c.start : end - map.stepAt(b - v.ms / 1000);
    edit(c, () => {
      fixCrossfade(layout(), c, key);
      setFade(c, key, Math.min(length, end - c.start));
    });
  }
  async function setGain(c) {
    const unchanged = watchProject(store);
    const db = Math.max(-96, gainToDb(c.gain ?? 1));
    const v = await formDialog('Clip gain', [
      { key: 'db', label: 'Gain (dB)', value: +db.toFixed(1), min: -96, max: 36, step: 0.1 },
    ], 'Set', 'Set to −96 dB for silence.');
    if (!v) return;
    if (!unchanged()) { showToast('Project changed. Reopen the clip to edit it.'); return; }
    edit(c, () => { c.gain = clipGain(v.db); });
  }
  async function normalize(c, selected, together) {
    try {
      const levels = await clipLevels(app, selected, { together });
      edit(c, () => { for (const row of levels) row.clip.gain = row.gain; });
      if (levels.some((row) => row.gain * row.peak < 10 ** (-1 / 20) - 1e-6 && row.gain === clipGain(36))) {
        showToast('Clip gain reached its +36 dB limit.');
      }
    } catch (err) { showToast(err.message); }
  }
  function gainItems(c) {
    const selected = S.selection.has(c.id) ? selection() : [c];
    return [
      { label: 'Edit gain…', action: () => setGain(c) },
      { label: 'Reset gain', action: () => reset({ c, kind: 'gain' }) },
      { label: selected.length > 1 ? 'Normalize each to −1 dBFS' : 'Normalize to −1 dBFS', action: () => normalize(c, selected, false) },
      ...(selected.length > 1 ? [{ label: 'Normalize as a group to −1 dBFS', action: () => normalize(c, selected, true) }] : []),
      { separator: true },
      { label: 'Copy gain', action: () => { copiedGain = c.gain ?? 1; } },
      { label: 'Paste gain', disabled: copiedGain == null, action: () => edit(c, () => { c.gain = copiedGain; }) },
    ];
  }
  function fadeItems(c, key) {
    const peer = linked(c, key);
    const current = shown(c);
    const adjust = (fn) => edit(c, () => { fixCrossfade(layout(), c, key); fn(); });
    return [
      { label: 'Set length in ms…', action: () => setTime(c, key) },
      { label: 'Length in steps', submenu: [0, 0.5, 1, 2, 4, 8, 16].map((n) => ({
        label: n ? `${n} step${n === 1 ? '' : 's'}` : 'None', checked: (current[key] || 0) === n, disabled: n > c.len,
        action: () => adjust(() => setFade(c, key, n)),
      })) },
      crossItem(c, key),
      { separator: true },
      ...SHAPES.map(([shape, label]) => ({
        label, checked: (current[key + 'Curve'] || 'linear') === shape, disabled: !current[key], action: () => adjust(() => {
          c[key + 'Curve'] = shape;
          if (peer) peer[otherSide(key) + 'Curve'] = shape;
        }),
      })),
      { label: 'Reset bend', disabled: !c[key + 'Tension'], action: () => reset({ c, kind: 'tension', key }) },
      { separator: true },
      { label: 'Copy fade', disabled: !current[key], action: () => { copiedFade = [current[key], current[key + 'Curve'] || 'linear', current[key + 'Tension'] || 0]; } },
      { label: 'Paste fade', disabled: !copiedFade, action: () => adjust(() => setFade(c, key, ...copiedFade)) },
      { label: 'Remove fade', disabled: !current[key], action: () => reset({ c, kind: 'length', key }) },
    ];
  }
  function items(c) {
    const sel = selection();
    return [
      { label: 'Gain', submenu: gainItems(c) },
      ...FADE_KEYS.map((k) => ({ label: fadeName(k), submenu: fadeItems(c, k) })),
      ...FADE_KEYS.map((k) => crossItem(c, k)).filter((item) => !item.disabled),
      ...(store.project.playlist.autoCrossfades || c.manualFades ? [{
        label: 'Manual fades only', checked: !!c.manualFades,
        action: () => edit(c, () => { if (c.manualFades) delete c.manualFades; else c.manualFades = true; }),
      }] : []),
      { label: sel.length > 1 ? 'Reset selected fades' : 'Reset fades', disabled: !sel.some((v) => v.fadeIn || v.fadeOut || v.manualFades),
        action: () => edit(c, () => {
          for (const v of sel) { delete v.manualFades; for (const k of FADE_KEYS) clearFade(v, k); }
        }) },
    ];
  }
  return { button, layout, toggle, pick, point, draw, clear, begin, move, items };
}
