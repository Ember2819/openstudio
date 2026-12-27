import { h } from '../util.js';
import { mixerRack } from './mixerrack.js';
import { mixerStrip } from './mixerstrip.js';
import { mixerControls } from './mixercontrols.js';
import { mixerSources } from '../mixersources.js';
import { overlayScrollbars, wheelScrollsHorizontally } from './scrollbars.js';
import { createMixerMeters } from './mixermeters.js';
import { fedTracks } from './mixerlogic.js';

// Keep a few columns on either side ready for wheel/trackpad scrolling.
// A small detached cache also makes jumping between buses inexpensive.
const SPARE = 6;
const CACHE = 40;

export function createMixer(app) {
  const { store, wm } = app;

  const win = wm.create({
    id: 'mixer', title: 'Mixer — Master', icon: 'mixer', minW: 520, minH: 330,
    rect: (dw, dh) => ({ x: 20, y: Math.max(20, dh - 490), w: Math.min(dw - 40, 1100), h: 470 }),
    visible: false,
  });

  const strips = []; // sparse, indexed by track number, only mounted controls
  const meters = createMixerMeters(app, win, strips);
  const { scheduleSize, sizeMeters } = meters;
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
        if (s?.el !== en.target) continue;
        s.onScreen = en.isIntersecting;
        if (s.onScreen) s.frame.fill(NaN); // its canvas may be stale
      }
    }, { root: stripsScroll, rootMargin: '0px 80px' })
    : null;

  let state = null, order = [];
  const cache = new Map();
  function mount(i, before) {
    const s = cache.get(i) ?? mixerStrip(i, store, meters, controls);
    cache.delete(i);
    strips[i] = s;
    s.onScreen = !onScreen || i === 0;
    meters.attach(s);
    if (!i) masterHolder.append(s.el);
    else {
      stripsEl.insertBefore(s.el, before);
      onScreen?.observe(s.el);
    }
    scheduleSize();
    return s;
  }

  function unmount(s) {
    onScreen?.unobserve(s.el);
    s.el.remove();
    delete strips[s.i];
    if (cache.size >= CACHE) cache.delete(cache.keys().next().value);
    cache.set(s.i, s);
  }

  // Lay out by absolute column rather than adding rounded strip widths.
  // This also keeps the scrollbar's full range available on first open.
  let width = 0, columns = 0, extent = 0;
  function display(first, refresh) {
    const low = Math.max(0, Math.floor(first) - SPARE);
    const high = Math.min(order.length, Math.ceil(first) + columns + SPARE);
    const wanted = new Set(order.slice(low, high));
    if (state.active) wanted.add(state.active); // keep the keyboard tab stop
    strips.forEach((s) => {
      if (s.i && !wanted.has(s.i)) {
        if (s.el.contains(document.activeElement) && order.includes(s.i)) wanted.add(s.i);
        else unmount(s);
      }
    });
    if (refresh) strips[0].refresh(state);
    let before = null;
    for (let k = order.length - 1; k >= 0; k--) {
      const i = order[k];
      if (!wanted.has(i)) continue;
      const current = strips[i];
      const s = current ?? mount(i, before);
      if (!current || refresh) s.refresh(state);
      const left = k * width;
      if (s.left !== left) { s.left = left; s.el.style.left = left + 'px'; }
      before = s.el;
    }
  }

  function layout(reveal = false, refresh = false) {
    if (!win.visible || !state) return;
    // The master occupies a fixed column outside the scroll pane. Its
    // width must already be reserved on the very first measurement.
    if (!strips[0]) mount(0);
    const available = stripsScroll.clientWidth;
    if (!available) return;
    const min = win.body.classList.contains('compact') ? 55 : 73;
    const scroll = stripsScroll.scrollLeft || 0;
    let first = width ? scroll / width : 0;
    const selected = order.indexOf(state.active);
    const wasVisible = selected >= Math.round(first) && selected < Math.round(first) + columns;
    const oldColumns = columns;
    columns = Math.max(1, Math.floor(available / min));
    if (width !== available / columns) {
      first = Math.round(first);
      width = available / columns;
      stripsEl.style.setProperty('--mx-strip-width', width + 'px');
    }
    if (extent !== order.length * width) {
      extent = order.length * width;
      stripsEl.style.width = extent + 'px';
    }
    if (selected >= 0 && (reveal || (wasVisible && oldColumns !== columns))) {
      first = Math.min(selected, Math.max(Math.round(first), selected + 1 - columns));
    }
    first = Math.max(0, Math.min(first, order.length - columns));
    display(first, refresh);
    const x = Math.round(first * width);
    if (x !== scroll) stripsScroll.scrollLeft = x;
  }
  function revealSelection() { layout(true); }
  stripsScroll.addEventListener('scroll', () => {
    if (win.visible && width && state) display(stripsScroll.scrollLeft / width, false);
  }, { passive: true });
  new ResizeObserver(() => { layout(); scheduleSize(); }).observe(stripsScroll);

  let shownTitle = '';
  function refreshAll() {
    const i = store.project.selected.mixer;
    const title = `Mixer — ${mixer()[i]?.name ?? ''}`;
    if (title !== shownTitle) { shownTitle = title; win.setTitle(title); }
    if (!win.visible) { state = null; return; }
    const changed = i !== state?.active;
    const headerFocused = changed && document.activeElement && document.activeElement === strips[state?.active]?.name;
    state = view();
    order = [];
    for (let j = 1; j < mixer().length; j++) {
      if (!state.used || state.used.has(j) || state.selection.has(j)) order.push(j);
    }
    layout(changed, true);
    if (headerFocused) strips[i]?.name.focus({ preventScroll: true });
    rack.syncFx(state.inputs);
  }

  // Channel and playlist edits only change which strips are lit: at most once a frame.
  let routeRaf = 0;
  const scheduleRefresh = () => { if (!routeRaf) routeRaf = requestAnimationFrame(() => { routeRaf = 0; refreshAll(); }); };

  function open() {
    state = null;
    refreshAll();
    sizeMeters();
    strips.forEach((s) => s.frame.fill(NaN));
  }

  // ------------------------------------------------------------------ wiring
  store.on('project', (e) => {
    // a different project: forget meter peaks and clips (an undo keeps them)
    if (!e?.history) stripsScroll.scrollLeft = 0;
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
  win.on('resize', () => { layout(); sizeMeters(); });
  if (win.visible) open(); // a saved layout may have opened it already
  else refreshAll();

  return {
    win, update() { if (state) meters.update(state.fed); },
    get selection() { return controls.selection; },
    select: controls.selectGroup,
    revealSelection() { win.show(); layout(true); },
  };
}
