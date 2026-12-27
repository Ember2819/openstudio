import { h } from '../util.js';
import { mixerRack } from './mixerrack.js';
import { mixerStrip } from './mixerstrip.js';
import { mixerControls } from './mixercontrols.js';
import { mixerSources } from '../mixersources.js';
import { MIXER_TRACKS } from '../state.js';
import { overlayScrollbars, wheelScrollsHorizontally } from './scrollbars.js';
import { createMixerMeters } from './mixermeters.js';
import { fedTracks } from './mixerlogic.js';

// Strips are built when the mixer first opens, not at startup: the first ones at once (enough to fill a wide
// window), the rest a few at a time while the app is idle.
const FIRST_STRIPS = 32;
const STRIP_BATCH = 8;

const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 250 }) : setTimeout(fn, 16));

export function createMixer(app) {
  const { store, wm } = app;

  const win = wm.create({
    id: 'mixer', title: 'Mixer — Master', icon: 'mixer', minW: 520, minH: 330,
    rect: (dw, dh) => ({ x: 20, y: Math.max(20, dh - 490), w: Math.min(dw - 40, 1100), h: 470 }),
    visible: false,
  });

  const strips = []; // strips[i] is track i; built in order, so the array never has holes
  const meters = createMixerMeters(app, win, strips);
  const { scheduleSize, sizeMeters, update } = meters;
  const stripsEl = h('div', { class: 'mx-strips' });
  const masterHolder = h('div', { class: 'mx-master' });
  const fxPanel = h('div', { class: 'mx-fx' });
  win.body.classList.add('mx-body');
  const stripsScroll = h('div', { class: 'mx-scroll' }, stripsEl);
  const stripsPane = h('div', { class: 'mx-scroll-wrap' }, stripsScroll);
  const controls = mixerControls(app, win, strips, meters, refreshAll, revealSelection);
  const rack = mixerRack(app, win, fxPanel, controls);
  win.body.append(controls.bar, h('div', { class: 'mx-console' }, masterHolder, stripsPane, fxPanel));
  overlayScrollbars(stripsScroll, { host: stripsPane, y: false });
  wheelScrollsHorizontally(stripsScroll);

  // Fill the available width with whole strips, leaving horizontal scrolling
  // for additional inserts. Only remeasure on a size or density change.
  let stripWidth = 0;
  function fitStrips() {
    const available = stripsScroll.clientWidth;
    if (!available) return;
    const min = win.body.classList.contains('compact') ? 55 : 73;
    const width = available / Math.max(1, Math.floor(available / min));
    if (width === stripWidth) return;
    const anchor = stripWidth && Math.round(stripsScroll.scrollLeft / stripWidth);
    stripWidth = width;
    stripsEl.style.setProperty('--mx-strip-width', width + 'px');
    stripsScroll.scrollLeft = Math.round(anchor * width);
  }
  new ResizeObserver(() => { fitStrips(); scheduleSize(); }).observe(stripsScroll);

  const mixer = () => store.project.mixer;
  function view() {
    const monitor = app.recorder?.monitorTrack;
    const data = controls.sync();
    if (monitor != null) data.used?.add(monitor);
    return { ...data, monitor, fed: fedTracks(store.project, monitor != null ? [monitor] : []), inputs: mixerSources(store.project) };
  }

  // only strips in (or near) view draw their meters
  const onScreen = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const en of entries) {
        const s = strips[Number(en.target.dataset.track)];
        if (!s) continue;
        s.onScreen = en.isIntersecting;
        if (s.onScreen) s.frame.fill(NaN); // its canvas may be stale
      }
    }, { root: stripsScroll, rootMargin: '0px 80px' })
    : null;

  // ------------------------------------------------------------------ building
  let opened = false; // strips exist only once the mixer has been opened
  let restJob = 0;
  function buildUpTo(n) {
    n = Math.min(n, MIXER_TRACKS);
    if (strips.length >= n) return;
    const state = view();
    while (strips.length < n) {
      const i = strips.length;
      const s = mixerStrip(i, store, meters, controls, !onScreen || i === 0);
      s.refresh(state);
      strips.push(s);
      if (i === 0) masterHolder.append(s.el);
      else { stripsEl.append(s.el); onScreen?.observe(s.el); }
    }
    scheduleSize();
  }
  function buildRest(deadline) {
    restJob = 0;
    do buildUpTo(strips.length + STRIP_BATCH);
    while (strips.length < MIXER_TRACKS && deadline?.timeRemaining?.() > 4);
    if (strips.length < MIXER_TRACKS) restJob = idle(buildRest);
  }
  function open() {
    if (!opened) {
      opened = true;
      buildUpTo(Math.max(FIRST_STRIPS, store.project.selected.mixer + 1));
      if (strips.length < MIXER_TRACKS && !restJob) restJob = idle(buildRest);
    }
    if (stale) refreshAll();
    showSelection();
    revealSelection();
    sizeMeters();
    for (const s of strips) s.frame.fill(NaN);
  }

  // ------------------------------------------------------------------ refresh
  let stale = false;
  function refreshAll() {
    if (!win.visible) { stale = true; showSelection(); return; }
    stale = false;
    const state = view();
    for (const s of strips) s.refresh(state);
    showSelection(state);
  }
  // channel and playlist edits only change which strips are lit: at most once a frame
  let routeRaf = 0;
  const scheduleRefresh = () => { if (!routeRaf) routeRaf = requestAnimationFrame(() => { routeRaf = 0; refreshAll(); }); };

  // ------------------------------------------------------------------ selection
  let shownSel = -1;
  let shownTitle = '';
  function revealSelection() {
    if (!win.visible) return;
    fitStrips();
    if (shownSel <= 0) return;
    const el = strips[shownSel]?.el;
    if (!el?.offsetWidth) return;
    const pane = stripsScroll.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const left = stripsScroll.scrollLeft + rect.left - pane.left;
    const right = stripsScroll.scrollLeft + rect.right - pane.right;
    // Layout rounds CSS widths to fractions of a pixel, which accumulate
    // over 125 strips. Round the final scroll toward the selected edge.
    const first = Math.round(stripsScroll.scrollLeft / rect.width) * rect.width;
    stripsScroll.scrollLeft = Math.max(0, Math.min(Math.floor(left), Math.max(Math.round(first), Math.ceil(right))));
  }
  function showSelection(state) {
    const i = store.project.selected.mixer;
    const title = `Mixer — ${mixer()[i]?.name ?? ''}`;
    if (title !== shownTitle) { shownTitle = title; win.setTitle(title); }
    if (shownSel !== i) {
      const headerFocused = document.activeElement === strips[shownSel]?.name && !!document.activeElement;
      shownSel = i;
      if (opened) buildUpTo(i + 1);
      if (headerFocused && win.visible) strips[i]?.name.focus({ preventScroll: true });
      revealSelection();
    }
    rack.syncFx(state?.inputs);
  }

  // ------------------------------------------------------------------ wiring
  store.on('project', (e) => {
    // a different project: forget meter peaks and clips (an undo keeps them)
    meters.restore(e?.history);
    controls.restore(e?.history);
    rack.invalidate();
    refreshAll();
  });
  store.on('mixer', refreshAll);
  store.on('channels', scheduleRefresh);
  store.on('pads', scheduleRefresh);
  store.on('playlist', scheduleRefresh);
  store.on('mixerSelection', refreshAll);
  store.on('monitor', scheduleRefresh);
  win.on('show', open);
  win.on('resize', () => { fitStrips(); sizeMeters(); });
  if (win.visible) open(); // a saved layout may have opened it already
  else showSelection();

  return { win, update };
}
