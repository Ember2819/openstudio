import { h, clamp, rgba, COLORS, fmtDb } from '../util.js';
import { acceptsAudio, droppedAudio, droppedId } from '../samples.js';
import { icon } from './icons.js';
import { clipColors } from './clipcolors.js';
import { createTrackHeaders } from './playlisttracks.js';
import { showMenu, showMenuBelow } from './menu.js';
import { promptDialog, formDialog, messageDialog } from './dialog.js';
import { markers, addMarker, removeMarker, markerRegions, splitByChannel, groupOf, groupClips, ungroupClips, pruneGroups } from '../playlistops.js';
import { applyTiming, retimeAudio } from '../audio/cliprange.js';
import { watchProject } from '../projectio.js';
import { guessLoopBpm } from '../audio/stretch.js';
import { createSnapSelect } from './snapselect.js';
import { snapSize, snapRound, snapFloor, timeGrid } from './snap.js';
import { sizeCanvas, roundRect } from './draw.js';
import { overlayScrollbars, scrollingToolbar } from './scrollbars.js';
import { T, appearance } from '../theme.js';
import { createClipHandles } from './cliphandles.js';
import { curveAt, describeTarget } from '../automation.js';
import { PLAYLIST_TRACKS, barSteps, beatSteps } from '../state.js';
import { keymap } from '../keymap.js';
import { clipMuted, playlistSolo, MAX_STEP } from '../timeline.js';
import { showToast } from './toast.js';
import { captureSources, movePlan, clipBounds, copyClips, paintStarts, sliceClip, slipOffset, sweptClips, trimClip } from '../clipedit.js';
import { fitSelection, laneHeight, overviewScale, MIN_SCALE, MAX_SCALE } from './playlistview.js';

const RULER_H = 26;
const CLIP_HEAD = 18;

const TOOLS = [
  ['draw', 'pencil', 'P', 'Draw', 'Place one pattern · Drag to move or trim · Shift-drag to copy'],
  ['paint', 'paint', 'B', 'Paint', 'Drag left or right to repeat the pattern in empty spaces'],
  ['delete', 'eraser', 'D', 'Delete', 'Drag over clips to remove them'],
  ['mute', 'mute', 'T', 'Mute', 'Drag over clips to mute or unmute each once'],
  ['slip', 'slip', 'S', 'Slip', 'Drag the source inside the clip without moving its edges'],
  ['slice', 'slice', 'C', 'Slice', 'Cut a clip or drag across tracks · Shift for a diagonal cut'],
  ['select', 'select', 'E', 'Select', 'Drag around clips · Ctrl with any tool · Shift to extend'],
];

const typeOf = (c) => c.type || 'pattern';

export function createPlaylist(app) {
  const { store, wm, transport } = app;
  const BAR = () => barSteps(store.project); // steps per bar / beat in the project's time signature
  const BEAT = () => beatSteps(store.project);

  const win = wm.create({
    id: 'playlist', title: 'Playlist', icon: 'playlist', minW: 560, minH: 260,
    rect: (dw, dh) => ({ x: 730, y: 14, w: Math.max(560, dw - 744), h: Math.max(300, dh - 28) }),
    visible: true,
  });

  const S = { tool: 'draw', scale: 7, selection: new Set(), clipboard: [], band: null };
  const pxStep = () => S.scale;
  let trackHeight = 56;
  let manualHeight = null;
  let openingEnd = store.playlistEndStep();
  let previousView = null;
  let session = store.session;

  // ---------------------------------------------------------------- layout
  const toolBtns = TOOLS.map(([id, ico, key, name, tip]) => h('button', {
    class: 'tbtn', 'data-tool': id, 'aria-label': name, 'data-hint': `${name} (${key} with typing piano off) — ${tip}`,
    onClick: () => chooseTool(id),
  }, icon(ico), h('span', {}, name)));
  function chooseTool(id) {
    S.tool = id;
    for (const b of toolBtns) {
      const active = b.dataset.tool === id;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }
  chooseTool(S.tool);
  const zoomOut = h('button', { class: 'tbtn', 'data-hint': 'Zoom out (Page Down)', onClick: () => zoom(1 / 1.3) }, icon('minus'));
  const zoomIn = h('button', { class: 'tbtn', 'data-hint': 'Zoom in (Page Up)', onClick: () => zoom(1.3) }, icon('plus'));
  const fit = h('button', { class: 'tbtn pl-fit', 'data-hint': 'Fit song · Shift-click to fit selected clips · Right-click for zoom options',
    onClick: (e) => fitView(e.shiftKey) }, icon('fit'), 'Fit');
  fit.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenuBelow(fit, [
      { label: 'Fit song', action: () => fitView() },
      { label: 'Fit selected clips', shortcut: 'Shift+5', disabled: !S.selection.size, action: () => fitView(true) },
      { label: 'Previous zoom', disabled: !previousView, action: restoreView },
    ]);
  });
  const heightButton = h('button', { class: 'pl-corner', 'data-hint': 'Track height · Alt+wheel over a track',
    onClick: () => showMenuBelow(heightButton, [['Automatic', null], ['Compact', 36], ['Standard', 56], ['Large', 80], ['Extra large', 120]]
      .map(([label, height]) => ({ label, checked: manualHeight === height, action: () => resizeTracks(height) }))) }, 'Tracks', icon('height'));
  const pickerToggle = h('button', {
    class: 'tbtn pl-picker-toggle', 'aria-controls': 'playlist-patterns', 'aria-label': 'Pattern picker',
    onClick: () => {
      setPicker(picker.hidden);
      try { localStorage.setItem('openstudio.playlistPicker', picker.hidden ? 'hide' : 'show'); } catch { /* temporary session */ }
    },
  }, icon('sidebar'));
  const selPatLabel = h('span');
  const selPat = h('button', {
    class: 'pl-selpat', 'data-hint': 'Pattern for drawing and painting', 'aria-haspopup': 'menu',
    onClick: () => showMenuBelow(selPat, store.project.patterns.map((p) => ({
      label: p.name, swatch: p.color, checked: p === store.currentPattern, action: () => store.selectPattern(p.id),
    }))),
  }, icon('pattern'), selPatLabel, icon('chevronDown'));
  const selectionStatus = h('span', { class: 'pl-selection', role: 'status' });

  const handles = createClipHandles(app, S, invalidate);
  const toolbar = h('div', { class: 'pr-toolbar' },
    pickerToggle,
    h('div', { class: 'pr-sep' }),
    h('div', { class: 'tb-group pl-tools', role: 'group', 'aria-label': 'Playlist tools' }, toolBtns),
    h('div', { class: 'pr-sep' }),
    createSnapSelect(app), handles.button,
    selPat, selectionStatus,
    h('div', { class: 'tb-flex' }),
    h('div', { class: 'tb-group pl-zoom' }, zoomOut, fit, zoomIn));

  const picker = h('div', { class: 'pl-picker', id: 'playlist-patterns', role: 'group', 'aria-label': 'Pattern picker' });
  const headsInner = h('div', { class: 'pl-heads-inner' });
  const heads = h('div', { class: 'pl-heads' }, headsInner);
  const cRuler = h('canvas', { class: 'pl-ruler' });
  const cGrid = h('canvas', { class: 'pl-grid' });
  const spacer = h('div', { class: 'pr-spacer' });
  const scroller = h('div', { class: 'pr-scroller', role: 'application', 'aria-label': 'Playlist arrangement' }, spacer);
  const gridWrap = h('div', { class: 'pr-gridwrap' }, cGrid, scroller);
  overlayScrollbars(scroller, { host: gridWrap });
  scrollingToolbar(toolbar);
  const playhead = h('div', { class: 'pr-playhead' });
  const overlay = h('div', { class: 'pl-overlay' }, playhead);
  const main = h('div', { class: 'pl-main' }, picker, heightButton, cRuler, heads, gridWrap, overlay);
  const root = h('div', { class: 'pr-root', tabIndex: 0 }, toolbar, main);
  win.body.append(root);
  main.style.gridTemplateRows = `${RULER_H}px minmax(0, 1fr)`;

  const g = { grid: cGrid.getContext('2d'), ruler: cRuler.getContext('2d') };
  const sizes = { gw: 0, gh: 0 };

  function layout() {
    const gw = gridWrap.clientWidth;
    const gh = gridWrap.clientHeight;
    if (!gw || !gh) return;
    const first = scroller.scrollLeft / pxStep();
    const top = scroller.scrollTop / trackHeight;
    sizes.gw = gw; sizes.gh = gh;
    if (openingEnd != null) S.scale = overviewScale(gw, BAR(), openingEnd);
    trackHeight = manualHeight ?? laneHeight(gh);
    sizeCanvas(cGrid, g.grid, gw, gh);
    sizeCanvas(cRuler, g.ruler, gw, RULER_H);
    updateSpacer();
    scroller.scrollLeft = first * pxStep();
    scroller.scrollTop = top * trackHeight;
    invalidate();
  }
  new ResizeObserver(layout).observe(gridWrap);

  const clips = () => store.project.playlist.clips;
  const tracks = () => store.project.playlist.tracks;
  const snap = () => snapSize(app.ui.snap, pxStep(), BEAT(), BAR());

  function totalSteps(last = store.playlistEndStep()) {
    const end = Math.ceil(last / BAR()) + 24;
    return Math.max(96, end) * BAR();
  }
  function updateSpacer() {
    headsInner.style.setProperty('--track-height', trackHeight + 'px');
    headsInner.classList.toggle('compact', trackHeight < 46);
    const end = store.playlistEndStep();
    spacer.style.width = `${Math.max(totalSteps(end) * pxStep(), end * pxStep() + sizes.gw)}px`;
    spacer.style.height = `${PLAYLIST_TRACKS * trackHeight}px`;
  }
  function zoom(f, anchorX = sizes.gw / 2) {
    const worldStep = (scroller.scrollLeft + anchorX) / pxStep();
    openingEnd = null;
    S.scale = clamp(S.scale * f, MIN_SCALE, MAX_SCALE);
    updateSpacer();
    scroller.scrollLeft = worldStep * pxStep() - anchorX;
    invalidate();
  }

  function resizeTracks(height, anchorY = 0) {
    const lane = (scroller.scrollTop + anchorY) / trackHeight;
    manualHeight = height;
    trackHeight = height ?? laneHeight(sizes.gh);
    updateSpacer();
    scroller.scrollTop = lane * trackHeight - anchorY;
    invalidate();
  }

  function captureView() {
    return { scale: S.scale, row: manualHeight, left: scroller.scrollLeft, y: scroller.scrollTop, openingEnd };
  }
  function setView(view) {
    previousView = captureView();
    openingEnd = view.openingEnd ?? null;
    S.scale = view.scale;
    resizeTracks(view.row);
    scroller.scrollLeft = view.left;
    scroller.scrollTop = view.y;
  }
  function restoreView() {
    if (previousView) setView(previousView);
  }
  function fitView(selected = false) {
    if (selected) {
      const bounds = clipBounds(clips().filter((c) => S.selection.has(c.id)));
      if (bounds) { setView(fitSelection(sizes.gw, sizes.gh, bounds)); return; }
    }
    setView({ scale: overviewScale(sizes.gw, BAR(), store.playlistEndStep(), true), row: null, left: 0, y: 0 });
  }

  const trackHeaders = createTrackHeaders(store, headsInner, {
    select(index, extend) {
      if (!extend) S.selection.clear();
      for (const c of clips()) if (c.track === index) S.selection.add(c.id);
      invalidate();
    },
    reveal(index) {
      const y = index * trackHeight;
      scroller.scrollTop = clamp(scroller.scrollTop, y + trackHeight - sizes.gh, y);
      // WebKit may also reveal the newly focused button in its parent.
      // Move the labels now, before that deferred focus scroll runs.
      positionHeaders();
    },
  });

  // ---------------------------------------------------------------- picker
  const pickerItems = new Map();
  let picked;
  function setPicker(show) {
    picker.hidden = !show;
    main.classList.toggle('hide-picker', !show);
    selPat.hidden = show;
    pickerToggle.setAttribute('aria-expanded', String(show));
    pickerToggle.dataset.hint = show ? 'Hide pattern picker' : 'Show pattern picker';
    if (show) revealPattern();
  }
  function revealPattern() {
    const item = pickerItems.get(picked);
    if (!item || !picker.clientHeight) return;
    const top = item.offsetTop, bottom = top + item.offsetHeight;
    if (top - RULER_H < picker.scrollTop) picker.scrollTop = top - RULER_H;
    else if (bottom > picker.scrollTop + picker.clientHeight) picker.scrollTop = bottom - picker.clientHeight;
  }
  let showPicker = true;
  try { showPicker = localStorage.getItem('openstudio.playlistPicker') !== 'hide'; } catch { /* temporary session */ }
  setPicker(showPicker);
  picker.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || !e.target.closest('.pl-pat')) return;
    const list = store.project.patterns;
    const i = list.indexOf(store.currentPattern);
    const next = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: list.length - 1 }[e.key];
    if (next == null && e.key !== 'F2') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'F2') { app.actions.renamePattern(picked); return; }
    store.selectPattern(list[clamp(next, 0, list.length - 1)].id);
    pickerItems.get(picked)?.focus({ preventScroll: true });
  });
  function buildPicker() {
    pickerItems.clear();
    picked = null;
    const add = h('button', { class: 'pl-pat-add', 'data-hint': 'New pattern', onClick: () => store.addPattern() }, icon('plus'));
    picker.replaceChildren(h('div', { class: 'pl-picker-title' }, 'Patterns', add));
    for (const p of store.project.patterns) {
      const item = h('button', { class: 'pl-pat', draggable: true, tabIndex: -1, 'aria-pressed': 'false', style: { '--pc': p.color },
        'data-hint': `${p.name} · Drag to arrange · Double-click to rename · Right-click for options` },
      icon('pattern'), h('span', { class: 'pl-pat-name' }, p.name));
      item.addEventListener('click', () => store.selectPattern(p.id));
      item.addEventListener('dblclick', () => app.actions.renamePattern(p.id));
      item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/openstudio-pattern', String(p.id)); e.dataTransfer.effectAllowed = 'copy'; });
      item.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu([
          { label: 'Rename…', action: () => app.actions.renamePattern(p.id) },
          { label: 'Color', submenu: COLORS.map((c) => ({ label: ' ', swatch: c, action: () => { store.checkpoint(); p.color = c; store.emit('patterns'); } })) },
          { label: 'Clone', action: () => store.clonePattern(p.id) },
          { label: 'Delete', disabled: store.project.patterns.length < 2, action: () => store.removePattern(p.id) },
        ], e.clientX, e.clientY);
      });
      pickerItems.set(p.id, item);
      picker.append(item);
    }
    refreshPicker();
  }

  function refreshPicker() {
    if (picked === store.project.selected.pattern) return;
    const old = pickerItems.get(picked);
    if (old) {
      old.classList.remove('selected');
      old.tabIndex = -1;
      old.setAttribute('aria-pressed', 'false');
    }
    const cur = store.currentPattern;
    picked = cur.id;
    const item = pickerItems.get(picked);
    if (item) {
      item.classList.add('selected');
      item.tabIndex = 0;
      item.setAttribute('aria-pressed', 'true');
      revealPattern();
    }
    selPatLabel.textContent = cur.name;
    selPat.style.setProperty('--pc', cur.color);
  }

  // --------------------------------------------------------------- drawing
  let raf = 0;
  function invalidate() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; if (win.visible) draw(); });
  }

  function draw() {
    if (!sizes.gw) return;
    const count = S.selection.size;
    const selected = count ? `${count} clip${count === 1 ? '' : 's'} selected` : '';
    if (selected !== selectionStatus.textContent) selectionStatus.textContent = selected;
    drawGrid();
    drawRuler();
    positionHeaders();
  }

  function positionHeaders() {
    if (heads.scrollTop) heads.scrollTop = 0;
    headsInner.style.transform = `translateY(${-scroller.scrollTop}px)`;
  }

  function drawGrid() {
    const ctx = g.grid;
    const { gw, gh } = sizes;
    const sx = scroller.scrollLeft;
    const sy = scroller.scrollTop;
    const px = pxStep();
    ctx.clearRect(0, 0, gw, gh);

    const { lines, barLine } = timeGrid(sx, gw, px, BEAT(), BAR(), snap());
    const barPx = barLine * px;
    const b0 = Math.floor(sx / barPx);
    const b1 = Math.ceil((sx + gw) / barPx);
    for (let b = b0; b <= b1; b++) {
      ctx.fillStyle = b % 2 === 0 ? T.gridA : T.gridB;
      ctx.fillRect(b * barPx - sx, 0, barPx, gh);
    }
    ctx.strokeStyle = T.gridLineEdge;
    ctx.lineWidth = 1;
    const t0 = Math.floor(sy / trackHeight);
    const t1 = Math.min(PLAYLIST_TRACKS, Math.ceil((sy + gh) / trackHeight));
    for (let t = t0; t <= t1; t++) {
      const y = Math.round(t * trackHeight - sy) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(gw, y); ctx.stroke();
    }
    for (const { x, level } of lines) {
      ctx.strokeStyle = level === 'bar' ? T.gridLineBar : level === 'beat' ? T.gridLineBeat : T.gridLineStep;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, gh); ctx.stroke();
    }
    const solo = playlistSolo(store.project);
    tracks().forEach((t, i) => {
      if ((!t.mute && (!solo || t.solo)) || i < t0 || i > t1) return;
      ctx.fillStyle = T.gridShade;
      ctx.fillRect(0, i * trackHeight - sy, gw, trackHeight);
    });

    const loop = store.project.loop;
    if (loop) {
      ctx.fillStyle = transport.loopEnabled ? T.loopFill : T.hover;
      ctx.fillRect(loop.start * px - sx, 0, (loop.end - loop.start) * px, gh);
    }

    for (const m of markers(store)) {
      const mx = Math.round(m.step * px - sx) + 0.5;
      if (mx < 0 || mx > gw) continue;
      ctx.strokeStyle = rgba(T.text, 0.25);
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(mx, 0); ctx.lineTo(mx, gh); ctx.stroke();
      ctx.setLineDash([]);
    }

    const patInfo = new Map();
    for (const c of clips()) {
      const x = c.start * px - sx;
      const w = c.len * px;
      const y = c.track * trackHeight - sy;
      if (x > gw || x + w < 0 || y > gh || y + trackHeight < 0) continue;
      drawClip(ctx, c, x, y + 1, w, trackHeight - 2, px, patInfo, gw, solo);
    }

    if (drag?.type === 'slice') {
      const x = drag.at * px - sx;
      const end = drag.end * px - sx;
      const down = drag.track <= drag.to;
      const y0 = (drag.track + (down ? 0 : 1)) * trackHeight - sy;
      const y1 = (drag.to + (down ? 1 : 0)) * trackHeight - sy;
      ctx.strokeStyle = T.selLine;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(end, y1); ctx.stroke();
      ctx.lineWidth = 1;
    }
    if (S.band) {
      const b = S.band;
      const x = Math.min(b.x0, b.x1) - sx, y = Math.min(b.y0, b.y1) - sy;
      ctx.fillStyle = T.selFill;
      ctx.fillRect(x, y, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0));
      ctx.strokeStyle = T.selLine;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0));
    }
  }

  function clipLook(c, solo) {
    const type = typeOf(c);
    const muted = clipMuted(store.project, c, solo);
    if (type === 'pattern') {
      const pat = store.pattern(c.pat);
      return pat ? { color: pat.color, name: pat.name, muted, pat } : null;
    }
    if (type === 'audio') {
      const s = store.samples.get(c.sampleId);
      return { color: '#4f8a9c', name: s?.name ?? 'Audio', muted, sample: s };
    }
    const auto = store.automation(c.autoId);
    return auto ? { color: auto.color, name: describeTarget(store, auto.target), muted, auto } : null;
  }

  // Reuse the swatches across repeated clips and playhead updates.
  const swatches = new Map();
  function swatch(look) {
    const key = look.muted ? 'muted' : look.color || T.accent;
    if (!swatches.has(key)) swatches.set(key, clipColors(T.gridA, look.muted ? T.clipMuted : key, look.muted));
    return swatches.get(key);
  }

  function glyph(ctx, x, y, type, muted) {
    if (muted) {
      ctx.beginPath();
      ctx.moveTo(x, y + 1); ctx.lineTo(x + 8, y + 9);
      ctx.moveTo(x, y + 9); ctx.lineTo(x + 8, y + 1);
      ctx.stroke();
    } else if (type === 'pattern') {
      ctx.fillRect(x, y + 1, 7, 2);
      ctx.fillRect(x + 3, y + 4, 6, 2);
      ctx.fillRect(x, y + 7, 4, 2);
    } else if (type === 'audio') {
      for (const [i, size] of [4, 6, 10, 4, 8].entries()) ctx.fillRect(x + i * 2, y + 5 - size / 2, 1, size);
    } else {
      ctx.beginPath();
      ctx.moveTo(x, y + 9); ctx.lineTo(x + 3, y + 3); ctx.lineTo(x + 6, y + 7); ctx.lineTo(x + 9, y + 1);
      ctx.stroke();
    }
  }

  function drawClip(ctx, c, x, y, w, hh, px, patInfo, gw, solo) {
    const look = clipLook(c, solo);
    if (!look) return;
    const sel = S.selection.has(c.id);
    const colors = swatch(look);
    const bodyY = y + CLIP_HEAD;
    const bodyH = hh - CLIP_HEAD;
    const type = typeOf(c);

    const left = Math.round(x), width = Math.max(2, Math.round(x + w) - left - 1);
    ctx.save();
    roundRect(ctx, left, y, width, hh, 3);
    ctx.clip();
    ctx.fillStyle = colors.body;
    ctx.fillRect(left, y, width, hh);
    ctx.fillStyle = colors.bar;
    ctx.fillRect(left, y, width, CLIP_HEAD);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, bodyY, width, bodyH);
    ctx.clip();
    const ink = colors.note;
    ctx.fillStyle = ink;
    if (type === 'pattern') drawMiniNotes(ctx, c, look.pat, x, bodyY, w, bodyH, px, patInfo, gw, ink);
    else if (type === 'audio') {
      handles.draw(ctx, c, x, bodyY, w, bodyH, gw, colors, drag);
    } else drawAutomationCurve(ctx, c, look.auto, x, bodyY, w, bodyH, px, gw, ink);
    ctx.restore();

    if (w > 20) {
      ctx.font = '600 11px Inter, "Noto Sans", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = ctx.strokeStyle = colors.label;
      const tx = Math.max(left, 0) + 6;
      const showGlyph = w >= 58;
      if (showGlyph) glyph(ctx, tx, y + 4, type, look.muted);
      const nameX = tx + (showGlyph ? 14 : 0), nameY = y + CLIP_HEAD / 2 + 0.5;
      if (w > 25) ctx.fillText(look.name, nameX, nameY);
      if (type === 'audio' && width >= 125) {
        const info = [c.reverse && 'Rev', c.pitch && `${c.pitch > 0 ? '+' : ''}${c.pitch} st`,
          c.stretch && `${c.stretch.bpm} BPM`, (c.gain ?? 1) !== 1 && `${fmtDb(c.gain)} dB`].filter(Boolean).join('  ·  ');
        if (info) {
          const after = nameX + ctx.measureText(look.name).width + 12;
          ctx.font = '500 10.5px Inter, "Noto Sans", sans-serif';
          const at = Math.min(gw, left + width) - ctx.measureText(info).width - 6;
          if (at >= after) ctx.fillText(info, at, nameY);
        }
      }
      if (c.group != null) ctx.fillRect(left + 2, y + 3, 2, CLIP_HEAD - 6);
    }
    ctx.restore();
    ctx.strokeStyle = sel ? colors.selected : colors.border;
    ctx.lineWidth = sel ? 2 : 1;
    roundRect(ctx, left + 0.5, y + 0.5, width - 1, hh - 1, 3);
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  function drawMiniNotes(ctx, c, pat, x, bodyY, w, bodyH, px, patInfo, gw, ink) {
    let info = patInfo.get(pat.id);
    if (!info) {
      let min = 127, max = 0, count = 0;
      const rows = Object.values(pat.notes).map((list) => list.filter((n) => !n.m)).filter((list) => list.length);
      for (const list of rows) for (const n of list) { min = Math.min(min, n.p); max = Math.max(max, n.p); count++; }
      info = { min, max, rows, count, len: store.patternSteps(pat) };
      patInfo.set(pat.id, info);
    }
    if (!info.count) return;
    // Below one pixel per repeat, show compact rows instead of overdraw.
    if (info.len * px < 1 && c.len > info.len * 2) {
      const rows = Math.min(Math.max(1, Math.floor(bodyH / 3)), info.rows.length);
      for (let i = 0; i < rows; i++) ctx.fillRect(x, Math.round(bodyY + (i + 0.5) / rows * bodyH), w, 1);
      return;
    }
    // Drum channels often share a single pitch. Give them separate rows in the clip preview.
    const drums = info.max === info.min;
    const range = drums ? info.rows.length : Math.max(12, info.max - info.min + 1);
    const nh = clamp(bodyH / range, 1.5, 4);
    const first = Math.max(0, Math.floor((c.offset + Math.max(0, -x / px)) / info.len));
    const end = Math.ceil((c.offset + Math.min(c.len, (gw - x) / px)) / info.len);
    for (let k = first; k < end; k++) {
      for (const [row, list] of info.rows.entries()) {
        for (const n of list) {
          const t = n.s - c.offset + k * info.len;
          if (t + n.l <= 0 || t >= c.len) continue;
          const nx = x + Math.max(0, t) * px;
          if (nx > gw || x + (t + n.l) * px < 0) continue;
          const nw = Math.max(1.5, (Math.min(t + n.l, c.len) - Math.max(0, t)) * px - 0.5);
          const line = drums ? (row + 0.5) / range : 0.5 - (n.p - (info.min + info.max) / 2) / (range - 1);
          const ny = bodyY + 2 + (bodyH - 4 - nh) * line;
          ctx.fillRect(Math.round(nx), Math.round(ny), Math.max(1, Math.round(nw)), Math.max(1, Math.round(nh)));
        }
      }
      const bx = x + (k * info.len - c.offset) * px;
      if (k > 0 && bx > x && bx < x + w) {
        ctx.fillStyle = rgba(ink, 0.17);
        ctx.fillRect(bx, bodyY, 1, bodyH);
        ctx.fillStyle = ink;
      }
    }
  }

  function drawAutomationCurve(ctx, c, auto, x, bodyY, w, bodyH, px, gw, ink) {
    if (!auto) return;
    const x0 = Math.max(0, -x);
    const x1 = Math.min(w, gw - x);
    ctx.beginPath();
    let started = false;
    for (let dx = x0; dx <= x1; dx += 2) {
      const v = curveAt(auto.points, dx / px + (c.offset || 0));
      const yy = bodyY + 3 + (bodyH - 6) * (1 - v);
      if (!started) { ctx.moveTo(x + dx, yy); started = true; } else ctx.lineTo(x + dx, yy);
    }
    if (!started) return;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineTo(x + x1, bodyY + bodyH);
    ctx.lineTo(x + x0, bodyY + bodyH);
    ctx.closePath();
    ctx.fillStyle = rgba(auto.color, 0.18);
    ctx.fill();
    ctx.lineWidth = 1;
  }

  function drawRuler() {
    const ctx = g.ruler;
    const { gw } = sizes;
    const sx = scroller.scrollLeft;
    const px = pxStep();
    ctx.fillStyle = T.rulerA;
    ctx.fillRect(0, 0, gw, RULER_H);

    const loop = store.project.loop;
    if (loop) {
      ctx.fillStyle = transport.loopEnabled ? T.loopBar : T.loopBarOff;
      ctx.fillRect(loop.start * px - sx, RULER_H - 8, (loop.end - loop.start) * px, 8);
    }

    ctx.font = '10px "Noto Sans", sans-serif';
    ctx.textBaseline = 'middle';
    const { lines } = timeGrid(sx, gw, px, BEAT(), BAR(), snap());
    for (const { step, x, level, label } of lines) {
      if (level === 'bar') {
        ctx.strokeStyle = label ? T.rulerMajor : T.rulerMinor;
        ctx.beginPath(); ctx.moveTo(x, label ? 4 : 14); ctx.lineTo(x, RULER_H); ctx.stroke();
        if (label) { ctx.fillStyle = T.rulerText; ctx.fillText(String(Math.round(step / BAR()) + 1), x + 4, 10); }
      } else if (level === 'beat') {
        ctx.strokeStyle = T.rulerTick;
        ctx.beginPath(); ctx.moveTo(x, 17); ctx.lineTo(x, RULER_H); ctx.stroke();
      }
    }
    // time markers: a flag with the name, over the bar numbers
    ctx.font = '600 10px "Noto Sans", sans-serif';
    for (const m of markers(store)) {
      const mx = Math.round(m.step * px - sx) + 0.5;
      const tw = ctx.measureText(m.name).width + 10;
      if (mx + tw < 0 || mx > gw) continue;
      ctx.fillStyle = T.text;
      ctx.fillRect(mx - 0.5, 0, 1, RULER_H);
      ctx.fillStyle = T.surface || T.rulerA;
      ctx.fillRect(mx + 1, 1, tw, 13);
      ctx.strokeStyle = T.text;
      ctx.strokeRect(mx + 1, 1.5, tw, 12);
      ctx.fillStyle = T.textBright || T.text;
      ctx.fillText(m.name, mx + 6, 8);
    }
    ctx.strokeStyle = T.gridEdge;
    ctx.beginPath(); ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(gw, RULER_H - 0.5); ctx.stroke();
  }

  /** The marker whose flag is under ruler x (in view pixels), or null. */
  function markerAtRuler(vx, vy) {
    if (vy > 15) return null;
    const px = pxStep();
    const sx = scroller.scrollLeft;
    const ctx = g.ruler;
    ctx.font = '600 10px "Noto Sans", sans-serif';
    for (const m of [...markers(store)].reverse()) {
      const mx = m.step * px - sx;
      if (vx >= mx - 3 && vx <= mx + ctx.measureText(m.name).width + 12) return m;
    }
    return null;
  }

  async function renameMarker(m) {
    const name = await promptDialog('Rename marker', m.name);
    if (name == null || !name.trim()) return;
    store.checkpoint();
    m.name = name.trim();
    delete m.section;
    store.emit('playlist');
  }

  function rulerMenu(e, step) {
    const at = snapRound(step, snap() || BEAT());
    const marker = markerAtRuler(e.offsetX, e.offsetY);
    const list = markers(store);
    showMenu([
      ...(marker ? [
        { label: `Rename “${marker.name}”…`, action: () => renameMarker(marker) },
        { label: `Delete “${marker.name}”`, action: () => { store.checkpoint(); removeMarker(store, marker.id); store.emit('playlist'); } },
        { separator: true },
      ] : []),
      { label: 'Add marker here', action: async () => {
        const name = await promptDialog('Add marker', `Marker ${list.length + 1}`);
        if (name == null) return;
        store.checkpoint();
        addMarker(store, at, name.trim());
        store.emit('playlist');
      } },
      { label: 'Jump to marker', disabled: !list.length, submenu: list.map((m) => ({ label: m.name, action: () => transport.seek(m.step) })) },
      { separator: true },
      { label: 'Loop between markers', disabled: !list.length, submenu: markerRegions(store, list).map(({ marker, next, loop }) => ({
        label: `${marker.name} → ${next?.name ?? 'end'}`, disabled: !loop, action: () => {
          store.checkpoint();
          store.project.loop = loop;
          store.emit('loop');
          transport.setLoop(true);
        },
      })) },
      { label: 'Clear loop', disabled: !store.project.loop, action: () => { store.checkpoint(); store.project.loop = null; store.emit('loop'); invalidate(); } },
    ], e.clientX, e.clientY);
  }

  // ----------------------------------------------------------- interaction
  const world = (e) => {
    const r = scroller.getBoundingClientRect();
    return { x: e.clientX - r.left + scroller.scrollLeft, y: e.clientY - r.top + scroller.scrollTop, vx: e.clientX - r.left };
  };
  const onScrollbar = (e) => {
    const r = scroller.getBoundingClientRect();
    return e.clientX - r.left > scroller.clientWidth || e.clientY - r.top > scroller.clientHeight;
  };
  const trackAt = (y) => clamp(Math.floor(y / trackHeight), 0, PLAYLIST_TRACKS - 1);

  function clipAt(step, track) {
    const list = clips();
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (c.track === track && step >= c.start && step < c.start + c.len) return c;
    }
    return null;
  }
  const onGlyph = (c, step) => {
    const px = pxStep();
    const dx = step * px - Math.max(scroller.scrollLeft, c.start * px);
    return c.len * px >= 58 && dx >= 5 && dx < 18;
  };
  const edgeOf = (c, step) => {
    const px = pxStep();
    if (c.len * px < 18) return null;
    if ((step - c.start) * px <= 6) return 'left';
    if ((c.start + c.len - step) * px <= 6) return 'right';
    return null;
  };

  /** Select a clip — a grouped clip brings its whole group along, like FL Studio (Shift adds a clip alone). */
  function selectClip(c) {
    S.selection.clear();
    S.selection.add(c.id);
    if (c.group != null) for (const m of groupOf(store, c)) S.selection.add(m.id);
    invalidate();
  }

  let dirtyNotify;
  function emitPlaylist() {
    dirtyNotify ??= requestAnimationFrame(() => { dirtyNotify = null; store.emit('playlist'); });
  }

  const patLen = (patId) => store.patternSteps(store.pattern(patId));
  const placeClip = (patId, track, start, len) => store.addClip({ type: 'pattern', pat: patId, track, start: Math.max(0, start), len });

  let drag = null;
  function beginDragEdit() {
    if (!drag.changed) store.checkpoint();
    drag.changed = true;
    emitPlaylist();
  }

  // A pointer event can skip over an entire short clip. Sweep the segment
  // between events and visit each crossed clip just once per gesture.
  function sweep(hits) {
    const touched = hits.filter((c) => c && !drag.done.has(c.id));
    if (!touched.length) return;
    beginDragEdit();
    for (const c of touched) {
      drag.done.add(c.id);
      if (drag.type === 'mute') c.mute = !c.mute;
      else S.selection.delete(c.id);
    }
    if (drag.type === 'delete') store.project.playlist.clips = clips().filter((c) => !drag.done.has(c.id));
    invalidate();
  }

  function paint(a, b) {
    const { track, start, len, patId } = drag;
    let positions;
    try { positions = paintStarts(clips(), track, start, len, a, b); }
    catch (error) { showToast(error.message); return; }
    if (!positions.length) return;
    beginDragEdit();
    for (const pos of positions) S.selection.add(placeClip(patId, track, pos, len).id);
    updateSpacer();
    invalidate();
  }

  function startMove(list, step, track, extra = {}) {
    return { type: 'move', anchor: step, anchorTrack: track, bounds: clipBounds(list),
      orig: list.map((c) => ({ c, base: { ...c } })), sources: captureSources(store, list), ...extra };
  }

  function cutLine(cut) {
    const lo = Math.min(cut.track, cut.to), hi = Math.max(cut.track, cut.to);
    const targets = clips().filter((c) => c.track >= lo && c.track <= hi);
    const selected = [];
    for (const c of targets) {
      const f = cut.track === cut.to ? 0 : (c.track - cut.track) / (cut.to - cut.track);
      const at = cut.at + (cut.end - cut.at) * f;
      if (at <= c.start + 1e-6 || at >= c.start + c.len - 1e-6) continue;
      if (!selected.length) beginDragEdit();
      const right = sliceClip(store, c, at, store.project.playlist.autoCrossfades ? handles.layout() : null);
      if (right) selected.push(right.id);
    }
    if (selected.length) S.selection = new Set(selected);
  }

  let pointer;
  function handleAt(hit, w) {
    if (hit?.type !== 'audio') return null;
    return handles.pick(hit, hit.start * pxStep() - scroller.scrollLeft,
      hit.track * trackHeight + 1 + CLIP_HEAD, hit.len * pxStep(), trackHeight - 2 - CLIP_HEAD, sizes.gw,
      { x: w.vx, y: w.y });
  }
  scroller.addEventListener('pointerleave', () => { if (!drag) handles.clear(); });
  scroller.addEventListener('contextmenu', (e) => e.preventDefault());
  scroller.addEventListener('pointerdown', (e) => {
    if (drag || (e.button !== 0 && e.button !== 2) || onScrollbar(e)) return;
    root.focus({ preventScroll: true });
    const w = world(e);
    const step = w.x / pxStep();
    const track = trackAt(w.y);
    const hit = clipAt(step, track);
    const sz = e.altKey ? 0 : snap();
    let tool = S.tool;
    const onTitle = hit && w.y - hit.track * trackHeight <= CLIP_HEAD + 1;
    if (onTitle && (e.button === 2 || (!e.ctrlKey && !e.metaKey && !e.shiftKey &&
      (tool === 'draw' || tool === 'paint') && onGlyph(hit, step)))) {
      // right-click on a clip's title bar: clip menu (right-click on the body deletes, as in FL Studio)
      showClipMenu(hit, e.clientX, e.clientY);
      return;
    }
    const handle = handleAt(hit, w);
    if (handle && (e.button === 2 || (!e.ctrlKey && !e.metaKey) || handle.kind === 'tension')) {
      drag = handles.begin(handle, e);
      if (drag) {
        pointer = e.pointerId;
        scroller.setPointerCapture(pointer);
      }
      return;
    }
    handles.clear();
    if (e.button === 2) tool = 'delete';
    else if (e.ctrlKey || e.metaKey) tool = 'select';
    pointer = e.pointerId;
    scroller.setPointerCapture(pointer);

    if (tool === 'delete' || tool === 'mute') {
      drag = { type: tool, done: new Set(), point: { step, row: w.y / trackHeight } };
      sweep([hit]);
      return;
    }
    if (tool === 'slice') {
      const at = snapRound(step, sz);
      drag = { type: 'slice', at, end: at, track, to: track };
      invalidate();
      return;
    }
    if (tool === 'slip') {
      if (!hit) return;
      if (!S.selection.has(hit.id)) selectClip(hit);
      const sel = clips().filter((c) => S.selection.has(c.id));
      drag = { type: 'slip', anchor: step, orig: sel.map((c) => ({ c, base: { ...c } })) };
      return;
    }

    if (hit) {
      const wasSelected = S.selection.has(hit.id);
      if (e.shiftKey && tool !== 'select') {
        // Shift-click toggles selection. Wait for movement before creating a copy.
        const list = wasSelected ? clips().filter((c) => S.selection.has(c.id)) : groupOf(store, hit);
        drag = startMove(list, step, track, { copy: true, toggle: hit.id });
        return;
      }
      if (!wasSelected) {
        if (!e.shiftKey) selectClip(hit);
        else S.selection.add(hit.id);
      } else if (e.shiftKey) { S.selection.delete(hit.id); invalidate(); return; }
      const sel = clips().filter((c) => S.selection.has(c.id));
      const edge = tool === 'draw' || tool === 'select' ? edgeOf(hit, step) : null;
      if (edge) {
        drag = { type: 'resize', side: edge, anchor: step, orig: sel.map((c) => ({ c, base: { ...c } })) };
      } else drag = startMove(sel, step, track);
      invalidate();
      return;
    }

    if (tool === 'select') {
      if (!e.shiftKey) S.selection.clear();
      drag = { type: 'band', single: e.shiftKey, base: new Set(S.selection) };
      S.band = { x0: w.x, y0: w.y, x1: w.x, y1: w.y };
      invalidate();
      return;
    }

    S.selection.clear();
    const patId = store.project.selected.pattern;
    const len = patLen(patId);
    const start = Math.max(0, snapFloor(step, sz));
    if (start + len > MAX_STEP) return;
    if (tool === 'paint') {
      drag = { type: 'paint', track, patId, len, start, min: 0, max: 0 };
      paint(0, 0);
      return;
    }
    store.checkpoint();
    const c = placeClip(patId, track, start, len);
    S.selection.add(c.id);
    drag = startMove([c], step, track, { changed: true });
    updateSpacer();
    emitPlaylist(); invalidate();
  });

  function movePointer(e) {
    const w = world(e);
    const step = w.x / pxStep();
    if (!drag) {
      if (onScrollbar(e)) return;
      const hit = clipAt(step, trackAt(w.y));
      const handle = handleAt(hit, w);
      handles.point(handle);
      if (handle) {
        scroller.style.cursor = handle.kind === 'length' ? 'ew-resize' : 'ns-resize';
        return;
      }
      const edge = hit && (S.tool === 'draw' || S.tool === 'select') ? edgeOf(hit, step) : null;
      if (hit && (S.tool === 'draw' || S.tool === 'paint') && onGlyph(hit, step) && w.y - hit.track * trackHeight <= CLIP_HEAD + 1) {
        scroller.style.cursor = 'pointer';
        return;
      }
      const cursor = { delete: 'crosshair', mute: 'pointer', slice: 'col-resize', slip: hit ? 'ew-resize' : 'default' };
      scroller.style.cursor = cursor[S.tool] ?? (edge ? 'ew-resize' : hit ? 'grab' : 'crosshair');
      return;
    }
    if (e.pointerId !== pointer) return;
    const sz = e.altKey ? 0 : snap();
    if (drag.type === 'handle') {
      handles.move(drag, e, pxStep(), sz, beginDragEdit);
    } else if (drag.type === 'move') {
      const { start, end, top, bottom } = drag.bounds;
      const ds = clamp(snapRound(step - drag.anchor, sz), -start, MAX_STEP - end);
      const dt = clamp(trackAt(w.y) - drag.anchorTrack, -top, PLAYLIST_TRACKS - bottom);
      if (ds === (drag.ds ?? 0) && dt === (drag.dt ?? 0)) return;
      let moved;
      try { moved = movePlan(store, drag.orig.map((o) => o.base), ds, dt, drag.sources, drag.copy); }
      catch (err) { if (!drag.warned) showToast(err.message); drag.warned = true; return; }
      beginDragEdit();
      if (drag.copy) {
        const copies = copyClips(store, drag.orig.map((o) => o.c), 0);
        drag.orig.forEach((o, i) => { o.c = copies[i]; o.base.id = copies[i].id; });
        S.selection = new Set(copies.map((c) => c.id));
        drag.copy = false;
      }
      drag.ds = ds; drag.dt = dt;
      drag.orig.forEach(({ c }, i) => {
        c.start = moved[i].start;
        c.track = moved[i].track;
        if (drag.sources?.[i]) applyTiming(c, moved[i]);
      });
      updateSpacer();
    } else if (drag.type === 'resize') {
      const ds = snapRound(step - drag.anchor, sz);
      for (const { c, base } of drag.orig) {
        const next = trimClip(store, base, drag.side, ds);
        if (c.start === next.start && c.len === next.len) continue;
        beginDragEdit();
        Object.assign(c, next);
      }
      updateSpacer();
    } else if (drag.type === 'slip') {
      const ds = snapRound(drag.anchor - step, sz);
      for (const { c, base } of drag.orig) {
        const offset = slipOffset(store, base, ds, transport.songTempo);
        if (offset === c.offset) continue;
        beginDragEdit();
        c.offset = offset;
      }
    } else if (drag.type === 'slice') {
      drag.to = trackAt(w.y);
      drag.end = e.shiftKey && drag.to !== drag.track ? snapRound(step, sz) : drag.at;
    } else if (drag.type === 'paint') {
      const index = Math.floor((step - drag.start) / drag.len);
      if (index < drag.min) { paint(index, drag.min - 1); drag.min = index; }
      if (index > drag.max) { paint(drag.max + 1, index); drag.max = index; }
    } else if (drag.type === 'band') {
      S.band.x1 = w.x; S.band.y1 = w.y;
      const x0 = Math.min(S.band.x0, S.band.x1) / pxStep(), x1 = Math.max(S.band.x0, S.band.x1) / pxStep();
      const t0 = trackAt(Math.min(S.band.y0, S.band.y1)), t1 = trackAt(Math.max(S.band.y0, S.band.y1));
      S.selection = new Set(drag.base);
      const groups = new Set();
      for (const c of clips()) {
        if (c.start >= x1 || c.start + c.len <= x0 || c.track < t0 || c.track > t1) continue;
        S.selection.add(c.id);
        if (!drag.single && c.group != null) groups.add(c.group);
      }
      if (groups.size) for (const c of clips()) if (groups.has(c.group)) S.selection.add(c.id);
    } else if (drag.type === 'delete' || drag.type === 'mute') {
      const point = { step, row: w.y / trackHeight };
      sweep(sweptClips(clips(), drag.point, point));
      drag.point = point;
    }
    invalidate();
  }
  scroller.addEventListener('pointermove', movePointer);

  const endDrag = (e) => {
    if (!drag || e.pointerId !== pointer) return;
    if (e.type === 'pointerup') {
      movePointer(e);
      if (drag.type === 'slice') cutLine(drag);
      if (drag.copy && !drag.changed) {
        if (S.selection.has(drag.toggle)) S.selection.delete(drag.toggle);
        else S.selection.add(drag.toggle);
      }
    }
    if (drag.type === 'handle') handles.clear();
    drag = null;
    S.band = null;
    invalidate();
  };
  scroller.addEventListener('pointerup', endDrag);
  scroller.addEventListener('pointercancel', endDrag);
  scroller.addEventListener('lostpointercapture', endDrag);

  scroller.addEventListener('dblclick', (e) => {
    if (onScrollbar(e)) return;
    const w = world(e);
    const hit = clipAt(w.x / pxStep(), trackAt(w.y));
    if (!hit) return;
    const type = typeOf(hit);
    if (type === 'pattern') { store.selectPattern(hit.pat); wm.get('rack').show(); }
    else if (type === 'auto') app.actions.openAutomation(hit.autoId);
  });

  function showClipMenu(c, x, y) {
    const type = typeOf(c);
    const pat = type === 'pattern' ? store.pattern(c.pat) : null;
    if (!S.selection.has(c.id)) selectClip(c);
    const sel = () => clips().filter((k) => S.selection.has(k.id));
    const items = [];
    if (pat) {
      items.push(
        { label: 'Open in channel rack', action: () => { store.selectPattern(pat.id); wm.get('rack').show(); } },
        { label: 'Open in piano roll', action: () => { store.selectPattern(pat.id); wm.get('piano').show(); } },
        { label: 'Rename pattern…', action: () => app.actions.renamePattern(pat.id) },
        { label: 'Make unique', action: () => makeUnique(c) },
        { label: 'Split by channel', disabled: store.project.channels.filter((ch) => pat.notes[ch.id]?.length).length < 2, action: () => {
          let made;
          try { made = store.transaction(() => splitByChannel(store, c)); }
          catch (err) { messageDialog('Split by channel', err.message); return; }
          if (!made.length) return;
          S.selection = new Set(made.map((x) => x.id));
          store.emit('patterns');
          store.emit('playlist');
        } },
        { label: 'Fit clip to pattern length', action: () => { store.checkpoint(); c.len = patLen(c.pat); c.offset = 0; store.emit('playlist'); } },
        { label: 'Color', submenu: COLORS.map((col) => ({ label: ' ', swatch: col, action: () => { store.checkpoint(); pat.color = col; store.emit('patterns'); } })) },
        { separator: true },
      );
    } else if (type === 'auto') {
      items.push({ label: 'Edit automation…', action: () => app.actions.openAutomation(c.autoId) }, { separator: true });
    } else if (type === 'audio') {
      items.push(
        { label: 'Edit sample…', action: () => app.actions.editSample(c.sampleId, { kind: 'clip', clip: c.id }) },
        ...handles.items(c),
        { label: 'Reverse', checked: !!c.reverse, action: () => { store.checkpoint(); if (c.reverse) delete c.reverse; else c.reverse = true; store.emit('playlist'); } },
        { label: c.pitch ? `Pitch (${c.pitch > 0 ? '+' : ''}${c.pitch} st)…` : 'Pitch…', action: async () => {
          const v = await formDialog('Clip pitch', [{ key: 'st', label: 'Semitones (length stays the same)', value: c.pitch ?? 0, min: -24, max: 24, step: 0.1 }], 'Set');
          if (!v) return;
          store.checkpoint();
          const st = Math.round(v.st * 10) / 10;
          if (st) c.pitch = st; else delete c.pitch;
          store.emit('playlist');
        } },
        { label: 'Follow the project tempo', submenu: [
          { label: 'Off (play as recorded)', checked: !c.stretch, action: () => tempoFollow(c, null) },
          { label: 'Stretch (keep the pitch)…', checked: c.stretch?.mode === 'stretch', action: () => tempoFollow(c, 'stretch') },
          { label: 'Resample (pitch follows)…', checked: c.stretch?.mode === 'resample', action: () => tempoFollow(c, 'resample') },
        ] },
        { separator: true },
      );
    }
    items.push(
      { label: 'Group selected', shortcut: 'Ctrl+G', disabled: sel().length < 2, action: () => {
        store.checkpoint();
        groupClips(store, sel());
        store.emit('playlist');
        invalidate();
      } },
      { label: 'Ungroup selected', shortcut: 'Ctrl+Shift+G', disabled: !sel().some((k) => k.group != null), action: () => {
        store.checkpoint();
        ungroupClips(store, sel());
        store.emit('playlist');
        invalidate();
      } },
      { label: 'Select all in group', disabled: c.group == null, action: () => { S.selection = new Set(groupOf(store, c).map((m) => m.id)); invalidate(); } },
      { label: 'Duplicate', shortcut: 'Ctrl+B', action: () => duplicateSelection() },
      ...(type !== 'auto' ? [{ label: S.selection.size > 1 ? 'Render selection to an audio clip' : 'Render to an audio clip', action: () => app.actions.renderClipsToAudio([...S.selection]) }] : []),
      { label: c.mute ? 'Unmute' : 'Mute', action: () => { store.checkpoint(); c.mute = !c.mute; store.emit('playlist'); } },
      { label: 'Delete', shortcut: 'Del', action: () => { store.checkpoint(); store.project.playlist.clips = clips().filter((k) => !S.selection.has(k.id)); S.selection.clear(); store.emit('playlist'); } },
    );
    showMenu(items, x, y);
  }

  async function tempoFollow(c, mode) {
    if (!mode && !c.stretch) return;
    const unchanged = watchProject(store);
    let stretch = null, fit;
    if (mode) {
      const buf = store.samples.get(c.sampleId)?.buffer ?? await app.engine.ensureSample(c.sampleId);
      if (!buf) { showToast('Could not decode this recording.'); return; }
      const guess = c.stretch?.bpm ?? guessLoopBpm(buf.duration, BAR() / 4, store.project.bpm);
      const v = await formDialog(mode === 'stretch' ? 'Stretch to the project tempo' : 'Resample to the project tempo', [
        { key: 'bpm', label: 'Source tempo (BPM)', value: guess, min: 20, max: 400, step: 0.01 },
        { key: 'range', label: 'Source range', value: 'trim', options: [['trim', 'Keep current trim'], ['full', 'Whole recording']] },
      ], 'Apply', mode === 'stretch' ? 'The recording follows the song tempo and keeps its pitch.' : 'The pitch changes as the song speeds up or slows down.');
      if (!v) return;
      stretch = { mode, bpm: v.bpm };
      if (v.range === 'full') fit = buf.duration;
    }
    if (!clips().includes(c) || !unchanged()) { showToast('Project changed. Check the clip and try again.'); return; }
    try {
      const next = retimeAudio(c, transport.songTempo, { stretch, fit });
      store.transaction(() => applyTiming(c, next));
      store.emit('playlist');
    } catch (err) { showToast(err.message); }
  }

  /** Clone the clip's pattern and point the clip at the clone so it can be edited independently. */
  function makeUnique(c) {
    const src = store.pattern(c.pat);
    if (!src) return;
    const copy = store.clonePattern(src.id); // checkpoints and selects the clone
    const base = src.name.replace(/ #\d+$/, '');
    let k = 2;
    while (store.project.patterns.some((p) => p.name === `${base} #${k}`)) k++;
    copy.name = `${base} #${k}`;
    c.pat = copy.id;
    store.emit('patterns');
    store.emit('playlist');
  }

  function copyTo(list, steps, tracks = 0, sources) {
    // A pattern, sample or automation may have gone away since Copy.
    const missing = list.some((c) => typeOf(c) === 'pattern' ? !store.pattern(c.pat)
      : typeOf(c) === 'auto' ? !store.automation(c.autoId) : !store.samples.has(c.sampleId));
    if (missing) { showToast('A clip source was removed. Copy the clips again.'); return; }
    let made;
    try { made = store.transaction(() => copyClips(store, list, steps, tracks, sources)); }
    catch (err) { showToast(err.message); return; }
    S.selection = new Set(made.map((c) => c.id));
    store.emit('playlist');
  }

  /** Copy the selected clips right after the selection (Ctrl+B). */
  function duplicateSelection() {
    const sel = clips().filter((c) => S.selection.has(c.id));
    if (!sel.length) return;
    const { start, end } = clipBounds(sel);
    const q = snap();
    const span = q ? Math.max(q, Math.ceil((end - start) / q - 1e-6) * q) : end - start;
    copyTo(sel, span);
  }

  const wheelZoom = (e) => {
    if (!e.deltaY) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const x = e.clientX - gridWrap.getBoundingClientRect().left;
      zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, clamp(x, 0, sizes.gw));
    } else if (e.altKey) {
      e.preventDefault();
      const y = e.clientY - gridWrap.getBoundingClientRect().top;
      resizeTracks(clamp(trackHeight + (e.deltaY < 0 ? 6 : -6), 32, 120), clamp(y, 0, sizes.gh));
    }
  };
  for (const el of [scroller, cRuler, heads]) el.addEventListener('wheel', wheelZoom, { passive: false });
  scroller.addEventListener('scroll', invalidate);
  appearance.on('change', () => { swatches.clear(); invalidate(); });
  heads.addEventListener('wheel', (e) => {
    if (!e.defaultPrevented) { e.preventDefault(); scroller.scrollTop += e.deltaY; }
  }, { passive: false });
  picker.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  // drag & drop: patterns, library samples, and audio files from the desktop
  const accepts = (e) => e.dataTransfer.types.includes('text/openstudio-pattern') || acceptsAudio(e.dataTransfer);
  scroller.addEventListener('dragover', (e) => { if (accepts(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  scroller.addEventListener('drop', async (e) => {
    if (!accepts(e)) return;
    // desktop files the playlist can't place (a project, say) are left to the window
    const files = [...e.dataTransfer.files];
    if (files.length && !files.some((f) => /\.(mid|midi|rmi|wav|mp3|ogg|flac|aiff?|aac|m4a)$/i.test(f.name) || /^audio\//.test(f.type))) return;
    e.preventDefault();
    const w = world(e);
    const sz = snap();
    const start = snapFloor(w.x / pxStep(), sz || 1);
    let track = trackAt(w.y);
    const patId = droppedId(e.dataTransfer, 'pattern');
    if (patId != null && store.pattern(patId)) {
      store.checkpoint();
      placeClip(patId, track, start, patLen(patId));
      store.emit('playlist');
    } else {
      const midi = files.filter((f) => /\.(mid|midi|rmi)$/i.test(f.name));
      const audio = droppedAudio(e.dataTransfer, app.browser);
      if (midi.length + audio.length + track > PLAYLIST_TRACKS) {
        messageDialog('Not enough playlist tracks', 'Drop these files higher in the playlist so each one has a track.');
        return;
      }
      const { session } = store;
      for (const file of midi) {
        await app.actions.importMidiFile(file, { track: track++, start });
        if (store.session !== session) return;
      }
      if (audio.length) await app.actions.importSamples(audio, { track, start });
    }
  });

  // ruler: click seeks, shift/right-drag selects a loop region, double-click clears it
  let scrub = null;
  const rulerStep = (e) => Math.max(0, (e.offsetX + scroller.scrollLeft) / pxStep());
  cRuler.addEventListener('contextmenu', (e) => e.preventDefault());
  cRuler.addEventListener('pointerdown', (e) => {
    cRuler.setPointerCapture(e.pointerId);
    const step = rulerStep(e);
    const marker = e.button === 0 && !e.shiftKey ? markerAtRuler(e.offsetX, e.offsetY) : null;
    if (marker) { transport.seek(marker.step); scrub = { type: 'marker', marker }; return; }
    if (e.button === 2) { scrub = { type: 'pending', x: e.clientX, step, e }; return; }
    if (e.shiftKey) {
      const a = snapRound(step, BEAT());
      scrub = { type: 'loop', a };
      store.checkpoint();
      store.project.loop = { start: a, end: a + BEAT() };
    } else {
      scrub = { type: 'seek' };
      transport.seek(snapRound(step, Math.min(snap() || 1, 4)));
    }
  });
  cRuler.addEventListener('pointermove', (e) => {
    if (!scrub) return;
    const step = rulerStep(e);
    if (scrub.type === 'marker') return;
    if (scrub.type === 'pending') {
      // a right-drag selects a loop region; a right-click without a drag opens the ruler menu
      if (Math.abs(e.clientX - scrub.x) < 4) return;
      const a = snapRound(scrub.step, BEAT());
      scrub = { type: 'loop', a };
      store.checkpoint();
    }
    if (scrub.type === 'seek') transport.seek(snapRound(step, Math.min(snap() || 1, 4)));
    else {
      const b = snapRound(step, BEAT());
      store.project.loop = { start: Math.min(scrub.a, b), end: Math.max(scrub.a, b) + (b === scrub.a ? BEAT() : 0) };
      invalidate();
    }
  });
  cRuler.addEventListener('pointerup', (e) => {
    if (scrub?.type === 'pending') { const st = scrub.step; scrub = null; rulerMenu(e, st); return; }
    if (scrub?.type === 'loop') { store.dirty = true; store.emit('loop'); if (!transport.loopEnabled) transport.setLoop(true); }
    scrub = null;
  });
  cRuler.addEventListener('dblclick', (e) => {
    const marker = markerAtRuler(e.offsetX, e.offsetY);
    if (marker) { renameMarker(marker); return; }
    if (store.project.loop && !e.shiftKey) { store.checkpoint(); store.project.loop = null; store.emit('loop'); invalidate(); }
  });

  // keyboard
  root.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (!ctrl && !e.altKey && e.shiftKey && e.code === 'KeyF') {
      handled();
      if (!e.repeat) handles.toggle();
      return;
    }
    if (!ctrl && !e.altKey && ['PageUp', 'PageDown'].includes(e.key)) {
      handled();
      zoom(e.key === 'PageUp' ? 1.3 : 1 / 1.3);
      return;
    }
    if (!ctrl && !e.altKey && e.shiftKey && ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'KeyZ'].includes(e.code)) {
      handled();
      const scale = { Digit1: 3, Digit2: 7, Digit3: 16 }[e.code];
      if (scale) zoom(scale / pxStep());
      else if (e.code === 'Digit4' && previousView) restoreView();
      else fitView(e.code !== 'Digit4');
      return;
    }
    if (!ctrl && !e.altKey && !e.shiftKey && !app.ui.typingPiano && !e.isComposing && !keymap.capturing) {
      const key = e.key.toUpperCase();
      const tool = TOOLS.find(([, , letter]) => letter === key);
      if (tool && !keymap.map().has(key)) { handled(); chooseTool(tool[0]); return; }
    }
    const sel = clips().filter((c) => S.selection.has(c.id));
    const removeSelection = () => { store.project.playlist.clips = clips().filter((c) => !S.selection.has(c.id)); S.selection.clear(); store.emit('playlist'); };
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!sel.length) return;
      handled();
      store.checkpoint();
      removeSelection();
    } else if (ctrl && e.key.toLowerCase() === 'a') {
      handled();
      S.selection = new Set(clips().map((c) => c.id));
      invalidate();
    } else if (ctrl && (e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'x')) {
      if (!sel.length) return;
      handled();
      S.clipboard = structuredClone(sel);
      S.copiedSources = captureSources(store, sel, true);
      if (e.key.toLowerCase() === 'x') { store.checkpoint(); removeSelection(); }
    } else if (ctrl && e.key.toLowerCase() === 'v') {
      if (!S.clipboard.length) return;
      handled();
      const at = snapFloor(transport.playing || transport.mode === 'song' ? transport.position() : scroller.scrollLeft / pxStep(), BAR());
      const { start, top, bottom } = clipBounds(S.clipboard);
      const track = clamp(Math.floor(scroller.scrollTop / trackHeight), 0, PLAYLIST_TRACKS - (bottom - top));
      copyTo(S.clipboard, at - start, track - top, S.copiedSources);
    } else if (ctrl && e.key.toLowerCase() === 'b') {
      handled();
      duplicateSelection();
    } else if (ctrl && e.key.toLowerCase() === 'g') {
      handled();
      if (e.shiftKey ? sel.some((c) => c.group != null) : sel.length >= 2) {
        store.checkpoint();
        if (e.shiftKey) ungroupClips(store, sel);
        else groupClips(store, sel);
        store.emit('playlist');
        invalidate();
      }
    } else if (ctrl && e.key.toLowerCase() === 'd') {
      handled();
      S.selection.clear(); invalidate();
    } else if (e.key === 'Escape') { S.selection.clear(); invalidate(); }
  });

  // ---------------------------------------------------------------- wiring
  store.on('project', () => {
    if (dirtyNotify != null) cancelAnimationFrame(dirtyNotify);
    dirtyNotify = null;
    pruneGroups(store);
    swatches.clear();
    S.selection.clear();
    handles.clear();
    S.band = drag = null;
    if (pointer != null && scroller.hasPointerCapture(pointer)) scroller.releasePointerCapture(pointer);
    if (session !== store.session) {
      session = store.session;
      S.clipboard.length = 0;
      S.copiedSources = null;
      previousView = manualHeight = null;
      openingEnd = store.playlistEndStep();
      scroller.scrollLeft = scroller.scrollTop = 0;
      layout();
    }
    trackHeaders.refresh();
    buildPicker();
    updateSpacer();
    invalidate();
  });
  store.on('playlist', () => { pruneGroups(store); trackHeaders.refresh(); updateSpacer(); invalidate(); });
  store.on('notes', invalidate);
  store.on('loop', invalidate);
  store.on('sampleReady', invalidate);
  store.on('patterns', () => { swatches.clear(); buildPicker(); invalidate(); });
  store.on('selection', refreshPicker);
  transport.on('change', invalidate);
  app.on('snap', invalidate);
  win.on('show', () => { layout(); revealPattern(); invalidate(); });
  trackHeaders.refresh();
  buildPicker();

  function update() {
    if (!win.visible) return;
    // song mode with something to play (an empty song falls back to the edited pattern, which has no place on the grid)
    const show = transport.effectiveMode === 'song';
    playhead.style.display = show ? 'block' : 'none';
    if (!show) return;
    const pos = transport.position();
    let x = pos * pxStep() - scroller.scrollLeft;
    if (transport.playing && (x > scroller.clientWidth - 30 || x < 0)) {
      scroller.scrollLeft = Math.max(0, pos * pxStep() - 60);
      x = pos * pxStep() - scroller.scrollLeft;
    }
    playhead.style.display = x < 0 || x > scroller.clientWidth ? 'none' : 'block';
    playhead.style.transform = `translateX(${x}px)`;
  }

  return { win, update };
}
