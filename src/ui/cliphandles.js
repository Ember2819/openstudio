import { clamp, h, gainToDb } from '../util.js';
import { FADE_KEYS, clearFade, crossfade, crossfadePair, setFade } from '../audio/clipfades.js';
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
      showMenuBelow(button, [
        ['show', 'Show fade and gain controls'], ['snap', 'Snap fades to grid'], ['preview', 'Show level changes in waveforms'],
      ].map(([key, label]) => ({ label, checked: settings[key], action: () => toggle(key) })));
    },
  }, icon('fades'));
  refresh();
  const controls = () => settings.show && (S.tool === 'draw' || S.tool === 'paint');
  function view(c, x, w, height, viewport) {
    const map = transport.songTempo;
    return envelopeView(c, store.samples.get(c.sampleId)?.buffer, 15 / store.project.bpm, map.varies ? map : null, x, w, height, viewport);
  }
  function draw(ctx, c, x, y, width, height, viewport, colors, drag) {
    const h = drag?.type === 'handle' ? drag : hover;
    drawEnvelope(ctx, view(c, x, width, height, viewport), y, colors, {
      controls: controls(), preview: settings.preview, active: h?.c === c ? h : null,
    });
  }
  function pick(c, x, y, width, height, viewport, point) {
    if (c?.type !== 'audio' || !controls()) return null;
    const v = view(c, x, width, height, viewport);
    const h = envelopeHit(v, point.x - x, point.y - y);
    return h && { ...h, c, label: handleLabel(c, h, v.fades) };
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
    const candidates = sel.includes(c) && sel.length === 2 ? sel : clips().filter((v) => v.track === c.track);
    let found;
    for (const v of candidates) {
      const pair = crossfadePair(c, v);
      if (!pair || (key === 'fadeIn' ? pair.right : pair.left) !== c) continue;
      if (found) return null;
      found = { v, pair };
    }
    return found;
  }
  function linked(c, key) {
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
      else if (kind === 'length') clearFade(c, key);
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
    return { ...h, type: 'handle', base: { ...c }, peer, x0: e.clientX, y0: e.clientY };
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
      if (near(c[key] || 0, length)) return;
      beginEdit();
      setFade(c, key, length, base[key + 'Curve'], base[key + 'Tension']);
    } else if (kind === 'gain') {
      const db = Math.max(-96, gainToDb(base.gain ?? 1)) + dy * (e.shiftKey ? 0.02 : 0.2);
      const gain = db <= -96 ? 0 : Math.min(4, 10 ** (Math.round(db * 10) / 200));
      if (gain === (c.gain ?? 1)) return;
      beginEdit();
      c.gain = gain;
    } else {
      const bend = key + 'Tension';
      const amount = clamp(Math.round((base[bend] || 0) * 100 + dy * (e.shiftKey ? 0.25 : 2)) / 100, -1, 1);
      if (amount === (c[bend] || 0)) return;
      beginEdit();
      c[bend] = amount;
      if (peer && !(e.ctrlKey || e.metaKey)) peer[otherSide(key) + 'Tension'] = -amount;
    }
    hint.set(handleLabel(c, d, fadeSeconds(c, end, 0, map)));
  }
  async function setTime(c, key) {
    const map = transport.songTempo;
    const end = audibleEnd(c, store.samples.get(c.sampleId)?.buffer?.duration, 0, map);
    const a = map.timeAt(c.start), b = map.timeAt(end);
    const ms = fadeSeconds(c, end, 0, map)[key] * 1000;
    const unchanged = watchProject(store);
    const v = await formDialog(fadeName(key), [
      { key: 'ms', label: 'Length (ms)', value: +ms.toFixed(3), min: 0, max: Math.ceil((b - a) * 1000), step: 0.001 },
    ], 'Apply');
    if (!v) return;
    if (!unchanged()) { showToast('Project changed. Reopen the clip to edit it.'); return; }
    const length = key === 'fadeIn' ? map.stepAt(a + v.ms / 1000) - c.start : end - map.stepAt(b - v.ms / 1000);
    edit(c, () => setFade(c, key, Math.min(length, end - c.start)));
  }
  async function setGain(c) {
    const unchanged = watchProject(store);
    const db = Math.max(-96, gainToDb(c.gain ?? 1));
    const v = await formDialog('Clip gain', [
      { key: 'db', label: 'Gain (dB)', value: +db.toFixed(1), min: -96, max: 12, step: 0.1 },
    ], 'Set', 'Set to −96 dB for silence.');
    if (!v) return;
    if (!unchanged()) { showToast('Project changed. Reopen the clip to edit it.'); return; }
    edit(c, () => { c.gain = v.db <= -96 ? 0 : 10 ** (v.db / 20); });
  }
  function gainItems(c) {
    return [
      { label: 'Edit gain…', action: () => setGain(c) },
      { label: 'Reset gain', action: () => reset({ c, kind: 'gain' }) },
      { label: 'Copy gain', action: () => { copiedGain = c.gain ?? 1; } },
      { label: 'Paste gain', disabled: copiedGain == null, action: () => edit(c, () => { c.gain = copiedGain; }) },
    ];
  }
  function fadeItems(c, key) {
    const peer = linked(c, key);
    return [
      { label: 'Set length in ms…', action: () => setTime(c, key) },
      { label: 'Length in steps', submenu: [0, 0.5, 1, 2, 4, 8, 16].map((n) => ({
        label: n ? `${n} step${n === 1 ? '' : 's'}` : 'None', checked: (c[key] || 0) === n, disabled: n > c.len,
        action: () => edit(c, () => setFade(c, key, n)),
      })) },
      crossItem(c, key),
      { separator: true },
      ...SHAPES.map(([shape, label]) => ({
        label, checked: (c[key + 'Curve'] || 'linear') === shape, disabled: !c[key], action: () => edit(c, () => {
          c[key + 'Curve'] = shape;
          if (peer) peer[otherSide(key) + 'Curve'] = shape;
        }),
      })),
      { label: 'Reset bend', disabled: !c[key + 'Tension'], action: () => reset({ c, kind: 'tension', key }) },
      { separator: true },
      { label: 'Copy fade', disabled: !c[key], action: () => { copiedFade = [c[key], c[key + 'Curve'] || 'linear', c[key + 'Tension'] || 0]; } },
      { label: 'Paste fade', disabled: !copiedFade, action: () => edit(c, () => setFade(c, key, ...copiedFade)) },
      { label: 'Remove fade', disabled: !c[key], action: () => reset({ c, kind: 'length', key }) },
    ];
  }
  function items(c) {
    const sel = selection();
    return [
      { label: 'Gain', submenu: gainItems(c) },
      ...FADE_KEYS.map((k) => ({ label: fadeName(k), submenu: fadeItems(c, k) })),
      ...FADE_KEYS.map((k) => crossItem(c, k)).filter((item) => !item.disabled),
      { label: sel.length > 1 ? 'Reset selected fades' : 'Reset fades', disabled: !sel.some((v) => v.fadeIn || v.fadeOut),
        action: () => edit(c, () => { for (const v of sel) for (const k of FADE_KEYS) clearFade(v, k); }) },
    ];
  }
  return { button, toggle, pick, point, draw, clear, begin, move, items };
}
