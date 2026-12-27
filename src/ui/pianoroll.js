import { h, clamp, isBlackKey, noteName, rgba, MAX_PITCH } from '../util.js';
import { noteColors, readableInk } from './clipcolors.js';
import { centeredPitch, pianoView, zoomPiano } from './pianoview.js';
import { showToast } from './toast.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';
import { createSnapSelect } from './snapselect.js';
import { snapSize, snapRound, snapFloor, timeGrid } from './snap.js';
import { sizeCanvas, roundRect } from './draw.js';
import { overlayScrollbars, scrollingToolbar } from './scrollbars.js';
import { T, appearance } from '../theme.js';
import { barSteps, beatSteps } from '../state.js';
import { kitKeyNames, isKitChannel } from '../audio/catalog.js';
import { formDialog, messageDialog } from './dialog.js';
import { hint } from './knob.js';
import { parseMidi } from '../midiimport.js';
import { noteBounds, arpeggiate, strum, chop, flam, snapToScale, velocityRamp, articulate, limitRange, quickLegato, glue, flipHorizontal, flipVertical, clampVelocity } from '../notetools.js';

const KEYS_W = 84;
const RULER_H = 22;
const VEL_H = 86;
const PITCHES = MAX_PITCH + 1;
const MIN_LEN = 0.0625;

const TOOLS = [
  ['draw', 'pencil', 'Draw — click to add notes, drag to move or resize, right-click to delete'],
  ['select', 'select', 'Select — drag a box to select notes (hold Ctrl for a temporary select tool)'],
  ['delete', 'eraser', 'Delete — click or drag over notes to remove them'],
  ['mute', 'mute', 'Mute — click notes to mute or unmute them'],
  ['slice', 'slice', 'Slice — click a note to cut it in two'],
];

const SCALES = {
  'Major': [0, 2, 4, 5, 7, 9, 11], 'Natural minor': [0, 2, 3, 5, 7, 8, 10], 'Harmonic minor': [0, 2, 3, 5, 7, 8, 11],
  'Dorian': [0, 2, 3, 5, 7, 9, 10], 'Phrygian': [0, 1, 3, 5, 7, 8, 10], 'Lydian': [0, 2, 4, 6, 7, 9, 11], 'Mixolydian': [0, 2, 4, 5, 7, 9, 10],
  'Major pentatonic': [0, 2, 4, 7, 9], 'Minor pentatonic': [0, 3, 5, 7, 10], 'Blues': [0, 3, 5, 6, 7, 10],
};
const ROOTS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// chord stamps (intervals above the clicked key), like FL Studio's stamp tool
// event lanes under the grid: what each note's stem shows and edits
const LANES = {
  v: { label: 'Velocity', min: 0.02, max: 1, get: (n) => n.v, set: (n, x) => { n.v = x; }, fmt: (x) => `${Math.round(x * 100)}%` },
  pan: { label: 'Pan', min: -1, max: 1, center: true, get: (n) => n.pan || 0, set: (n, x) => { if (Math.abs(x) < 0.03) delete n.pan; else n.pan = Math.round(x * 100) / 100; }, fmt: (x) => (Math.abs(x) < 0.03 ? 'C' : `${Math.round(Math.abs(x) * 100)}% ${x < 0 ? 'L' : 'R'}`) },
  mx: { label: 'Mod X (cutoff)', min: -1, max: 1, center: true, get: (n) => n.mx || 0, set: (n, x) => { if (Math.abs(x) < 0.03) delete n.mx; else n.mx = Math.round(x * 100) / 100; }, fmt: (x) => `${x > 0 ? '+' : ''}${Math.round(x * 100)}%` },
  my: { label: 'Mod Y (resonance)', min: -1, max: 1, center: true, get: (n) => n.my || 0, set: (n, x) => { if (Math.abs(x) < 0.03) delete n.my; else n.my = Math.round(x * 100) / 100; }, fmt: (x) => `${x > 0 ? '+' : ''}${Math.round(x * 100)}%` },
  fine: { label: 'Fine pitch', min: -120, max: 120, center: true, get: (n) => n.fine || 0, set: (n, x) => { const c = Math.round(x); if (Math.abs(c) < 3) delete n.fine; else n.fine = c; }, fmt: (x) => `${x > 0 ? '+' : ''}${Math.round(x)} ct` },
};

const CHORDS = {
  'Major': [0, 4, 7], 'Minor': [0, 3, 7], 'Power': [0, 7, 12], 'Sus2': [0, 2, 7], 'Sus4': [0, 5, 7],
  'Diminished': [0, 3, 6], 'Augmented': [0, 4, 8], 'Major 7': [0, 4, 7, 11], 'Minor 7': [0, 3, 7, 10],
  'Dominant 7': [0, 4, 7, 10], 'Minor 9': [0, 3, 7, 10, 14], 'Major 9': [0, 4, 7, 11, 14], 'Add 9': [0, 4, 7, 14],
};

export function createPianoRoll(app) {
  const { store, wm, transport, engine } = app;
  const BAR = () => barSteps(store.project); // steps per bar / beat in the project's time signature
  const BEAT = () => beatSteps(store.project);

  const win = wm.create({
    id: 'piano', title: 'Piano roll', icon: 'pianoroll', minW: 520, minH: 280,
    rect: (dw, dh) => ({ x: Math.max(20, dw * 0.04), y: Math.max(40, dh * 0.2), w: Math.min(1000, dw - 60), h: Math.min(540, dh - 80) }),
    visible: false,
  });

  const S = { tool: 'draw', px: 24, rowH: 16, selection: new Set(), lastLen: null, clipboard: [], ghosts: true, band: null, pressed: new Set(), scale: null /* {root, name} */, chord: null, lane: 'v', slide: false };

  // ---------------------------------------------------------------- layout
  const toolBtns = TOOLS.map(([id, ico, tip]) => {
    const b = h('button', { class: 'tbtn', 'data-hint': tip, onClick: () => { S.tool = id; refreshTools(); } }, icon(ico));
    b._id = id;
    return b;
  });
  const refreshTools = () => toolBtns.forEach((b) => b.classList.toggle('on', b._id === S.tool));
  refreshTools();

  const chanLabel = h('span', { class: 'pr-chan-name' }, '');
  const chanSwatch = h('span', { class: 'pat-swatch' });
  const chanBtn = h('button', { class: 'dd pr-chan', 'data-hint': 'Channel being edited — click to switch' }, chanSwatch, chanLabel, h('span', { class: 'caret' }, '▼'));
  chanBtn.addEventListener('click', () => {
    showMenuBelow(chanBtn, store.project.channels.map((c) => ({ label: c.name, swatch: c.color, checked: c.id === store.project.selected.channel, action: () => store.selectChannel(c.id) })));
  });
  const scaleLabel = h('span', {}, 'Scale: off');
  const scaleBtn = h('button', { class: 'dd', 'data-hint': 'Highlight the notes of a scale' }, scaleLabel, h('span', { class: 'caret' }, '▼'));
  scaleBtn.addEventListener('click', () => {
    const setScale = (sc) => { S.scale = sc; scaleLabel.textContent = sc ? `${ROOTS[sc.root]} ${sc.name}` : 'Scale: off'; invalidate(); };
    const root = S.scale?.root ?? 0;
    showMenuBelow(scaleBtn, [
      { label: 'No highlighting', checked: !S.scale, action: () => setScale(null) },
      { separator: true },
      { label: `Root: ${ROOTS[root]}`, submenu: ROOTS.map((r, i) => ({ label: r, checked: root === i, action: () => setScale({ root: i, name: S.scale?.name ?? 'Major' }) })) },
      { separator: true },
      ...Object.keys(SCALES).map((name) => ({ label: name, checked: S.scale?.name === name, action: () => setScale({ root, name }) })),
    ]);
  });
  const chordLabel = h('span', {}, 'Stamp: off');
  const chordBtn = h('button', { class: 'dd', 'data-hint': 'Stamp — draw whole chords with one click' }, chordLabel, h('span', { class: 'caret' }, '▼'));
  chordBtn.addEventListener('click', () => {
    const setChord = (c) => { S.chord = c; chordLabel.textContent = c ? `Stamp: ${c}` : 'Stamp: off'; };
    showMenuBelow(chordBtn, [
      { label: 'Off (single notes)', checked: !S.chord, action: () => setChord(null) },
      { separator: true },
      ...Object.keys(CHORDS).map((name) => ({ label: name, checked: S.chord === name, action: () => setChord(name) })),
    ]);
  });
  const toolsBtn = h('button', { class: 'dd', 'data-hint': 'Piano roll tools — act on the selection, or on every note when nothing is selected' }, h('span', {}, 'Tools'), h('span', { class: 'caret' }, '▼'));
  toolsBtn.addEventListener('click', () => {
    showMenuBelow(toolsBtn, [
      { label: 'Quick quantize', shortcut: 'Ctrl+Q', action: () => quantize() },
      { label: 'Quantize start times only', action: () => quantize(true) },
      { label: 'Quick legato', shortcut: 'Ctrl+L', action: () => legato() },
      { label: 'Glue same-pitch notes', shortcut: 'Ctrl+G', action: () => transform((list) => glue(list)) },
      { separator: true },
      { label: 'Duplicate', shortcut: 'Ctrl+B', action: () => duplicate() },
      { label: 'Transpose octave up', shortcut: 'Ctrl+↑', action: () => transpose(12) },
      { label: 'Transpose octave down', shortcut: 'Ctrl+↓', action: () => transpose(-12) },
      { label: 'Flip horizontally', action: () => transform((list) => flipHorizontal(list)) },
      { label: 'Flip vertically', action: () => transform((list) => flipVertical(list)) },
      { separator: true },
      { label: 'Arpeggiate…', shortcut: 'Alt+A', action: () => arpDialog() },
      { label: 'Strum…', shortcut: 'Alt+S', action: () => strumDialog() },
      { label: 'Chop…', shortcut: 'Alt+U', action: () => chopDialog() },
      { label: 'Flam', action: () => transform((list) => flam(list, { offset: Math.min(0.5, (snap() || 1) / 4) })) },
      { label: 'Articulate', submenu: [
        { label: 'Staccato (50%)', action: () => transform((list) => articulate(list, 0.5)) },
        { label: 'Short (25%)', action: () => transform((list) => articulate(list, 0.25)) },
        { label: 'Tenuto (90%)', action: () => transform((list) => articulate(list, 0.9)) },
      ] },
      { label: 'Snap pitches to scale', disabled: !S.scale, action: () => transform((list) => snapToScale(list, S.scale.root, SCALES[S.scale.name])) },
      { label: 'Limit to range…', action: () => limitDialog() },
      { separator: true },
      { label: 'Randomize velocity', shortcut: 'Alt+R', action: () => randomize() },
      { label: 'Humanize timing', action: () => humanize() },
      { label: 'Scale velocity to 100%', action: () => edit((list) => { const max = noteBounds(list).peak; if (!(max > 0)) return; for (const n of list) n.v = clamp(n.v / max, 0.02, 1); }) },
      { label: 'Fade in (velocity)', action: () => transform((list) => velocityRamp(list, 0.15, noteBounds(list).peak)) },
      { label: 'Fade out (velocity)', action: () => transform((list) => velocityRamp(list, noteBounds(list).peak, 0.15)) },
      { label: 'Toggle slide', action: () => edit((list) => { const on = !list.every((n) => n.sl); for (const n of list) { if (on) n.sl = true; else delete n.sl; } }) },
      { label: 'Reset pan, fine pitch and mod X / Y', action: () => edit((list) => { for (const n of list) { delete n.pan; delete n.fine; delete n.mx; delete n.my; } }) },
      { separator: true },
      { label: 'Select all', shortcut: 'Ctrl+A', action: () => { S.selection = new Set(notes()); invalidate(); } },
      { label: 'Deselect', shortcut: 'Ctrl+D', action: () => { S.selection.clear(); invalidate(); } },
    ]);
  });
  // slide mode: new notes are slide notes (they bend the notes under them instead of playing)
  const slideBtn = h('button', { class: 'tbtn', 'data-hint': 'Slide — new notes glide the notes already playing to their pitch (FL slide notes)', onClick: () => { S.slide = !S.slide; slideBtn.classList.toggle('on', S.slide); } }, icon('slide'));
  const ghostBtn = h('button', { class: 'tbtn on', 'data-hint': 'Show notes of other channels as ghosts', onClick: () => { S.ghosts = !S.ghosts; ghostBtn.classList.toggle('on', S.ghosts); invalidate(); } }, icon('note'));
  const zoomOut = h('button', { class: 'tbtn', 'data-hint': 'Zoom out (Page Down)', onClick: () => zoom(1 / 1.3) }, icon('minus'));
  const zoomIn = h('button', { class: 'tbtn', 'data-hint': 'Zoom in (Page Up)', onClick: () => zoom(1.3) }, icon('plus'));
  const fit = h('button', {
    class: 'tbtn pr-fit', 'data-hint': 'Fit pattern · Shift-click to fit selected notes · Right-click for zoom options',
    onClick: (e) => fitView(e.shiftKey),
  }, icon('fit'), 'Fit');
  fit.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenuBelow(fit, [
      { label: 'Fit pattern', action: () => fitView() },
      { label: 'Fit selected notes', shortcut: 'Shift+5', disabled: !S.selection.size, action: () => fitView(true) },
      { label: 'Previous zoom', shortcut: 'Shift+4', disabled: !previousView, action: () => setView(previousView) },
    ]);
  });
  const status = h('span', { class: 'pr-status', role: 'status' });
  win.titleExtra.append(chanBtn, status, h('span', { class: 'tb-flex' }),
    h('div', { class: 'tb-group pr-zoom' }, zoomOut, fit, zoomIn));

  const toolbar = h('div', { class: 'pr-toolbar' },
    h('div', { class: 'tb-group' }, toolBtns),
    h('div', { class: 'pr-sep' }),
    createSnapSelect(app),
    h('div', { class: 'pr-sep' }),
    scaleBtn,
    chordBtn,
    toolsBtn,
    slideBtn,
    ghostBtn);

  const cRuler = h('canvas', { class: 'pr-ruler', 'data-hint': 'Seek in the current pattern or its nearest audible song clip' });
  const cKeys = h('canvas', { class: 'pr-keys' });
  const cGrid = h('canvas', { class: 'pr-grid' });
  const cVel = h('canvas', { class: 'pr-vel' });
  const spacer = h('div', { class: 'pr-spacer' });
  const scroller = h('div', { class: 'pr-scroller', role: 'application', 'aria-label': 'Piano roll notes' }, spacer);
  const gridWrap = h('div', { class: 'pr-gridwrap' }, cGrid, scroller);
  overlayScrollbars(scroller, { host: gridWrap });
  scrollingToolbar(toolbar);
  const playhead = h('div', { class: 'pr-playhead' });
  const overlay = h('div', { class: 'pr-overlay' }, playhead);
  const velLabel = h('button', { class: 'pr-vel-label', 'data-hint': 'Note property shown in the event lane — click to switch (velocity, pan, mod X / Y, fine pitch)' }, LANES.v.label, h('span', { class: 'caret' }, ' ▾'));
  velLabel.addEventListener('click', () => {
    showMenuBelow(velLabel, Object.entries(LANES).map(([id, lane]) => ({ label: lane.label, checked: S.lane === id, action: () => {
      S.lane = id;
      velLabel.firstChild.textContent = lane.label;
      invalidate();
    } })));
  });

  const keySize = h('button', { class: 'pr-corner', 'data-hint': 'Key height · Ctrl+Shift+wheel to zoom vertically',
    onClick: () => showMenuBelow(keySize, [10, 14, 18, 22, 28, 36].map((height) => ({
      label: `${height} px`, checked: S.rowH === height, action: () => zoom(1, undefined, height - S.rowH),
    }))),
  }, 'Keys', icon('height'));
  const main = h('div', { class: 'pr-main' },
    keySize, cRuler,
    cKeys, gridWrap,
    velLabel, cVel,
    overlay);
  const root = h('div', { class: 'pr-root', tabIndex: 0 }, toolbar, main);
  win.body.append(root);

  const g2 = { grid: cGrid.getContext('2d'), ruler: cRuler.getContext('2d'), keys: cKeys.getContext('2d'), vel: cVel.getContext('2d') };
  const sizes = { gw: 0, gh: 0 };

  let firstLayout = true, openingView = null, previousView = null, pointer = null;
  function layout() {
    const gw = gridWrap.clientWidth;
    const gh = gridWrap.clientHeight;
    if (!gw || !gh) return;
    // Maximize and tiling can resize the newly shown window immediately.
    // Refit an untouched opening view, but preserve deliberate navigation.
    const resizing = gw !== sizes.gw || gh !== sizes.gh;
    const refit = openingView && resizing && Math.abs(scroller.scrollLeft - openingView.left) < 2 &&
      Math.abs(scroller.scrollTop - openingView.y) < 2;
    sizes.gw = gw; sizes.gh = gh;
    sizeCanvas(cGrid, g2.grid, gw, gh);
    sizeCanvas(cRuler, g2.ruler, gw, RULER_H);
    sizeCanvas(cKeys, g2.keys, KEYS_W, gh);
    sizeCanvas(cVel, g2.vel, gw, VEL_H);
    updateSpacer();
    if (firstLayout || refit) { firstLayout = false; fitView(false, true); }
    invalidate();
  }
  new ResizeObserver(layout).observe(gridWrap);

  const pat = () => store.currentPattern;
  const chan = () => store.selectedChannel;
  const notes = () => (chan() ? pat().notes[chan().id] ?? [] : []);
  /** Map(key -> name) when the channel is a full drum kit, else null (keys are labelled with drum names). */
  const kitNames = () => {
    const ch = chan();
    const cat = app.actions.catalog();
    return ch && cat && isKitChannel(ch) ? kitKeyNames(cat, ch.program) : null;
  };
  const totalSteps = () => store.patternSteps(pat()) + 2 * BAR();
  const snap = () => snapSize(app.ui.snap, S.px, BEAT(), BAR());

  function updateSpacer() {
    spacer.style.width = `${totalSteps() * S.px}px`;
    spacer.style.height = `${PITCHES * S.rowH}px`;
  }

  function captureView() {
    return { scale: S.px, row: S.rowH, left: scroller.scrollLeft, y: scroller.scrollTop };
  }

  function setView(view, remember = true) {
    if (remember) previousView = captureView();
    S.px = view.scale;
    S.rowH = view.row;
    updateSpacer();
    scroller.scrollLeft = view.left;
    scroller.scrollTop = view.y;
    openingView = remember ? null : captureView();
    invalidate();
  }

  function fitView(selection = false, opening = false) {
    if (!sizes.gw || !sizes.gh) return;
    setView(pianoView({
      width: sizes.gw, height: sizes.gh, steps: store.patternSteps(pat()), root: chan()?.rootPitch,
      notes: selection && S.selection.size ? S.selection : notes(), selection, opening,
    }), !opening);
  }

  function zoom(f, x = sizes.gw / 2, rowDelta = 0, y = sizes.gh / 2) {
    setView(zoomPiano(captureView(), f, rowDelta, x, y));
  }

  // --------------------------------------------------------------- drawing
  let raf = 0;
  function invalidate() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; if (win.visible) draw(); });
  }

  function draw() {
    if (!sizes.gw) return;
    const count = S.selection.size || notes().length;
    const summary = `${pat().name} · ${count} note${count === 1 ? '' : 's'}${S.selection.size ? ' selected' : ''}`;
    if (status.textContent !== summary) status.textContent = summary;
    const { lines } = timeGrid(scroller.scrollLeft, sizes.gw, S.px, BEAT(), BAR(), snap());
    const colors = new Map();
    const swatch = (n, selected) => {
      const velocity = Math.round(n.v * 32);
      const key = velocity + (n.m ? 64 : 0) + (selected ? 128 : 0);
      if (!colors.has(key)) colors.set(key, noteColors(T.gridA, chan().color, velocity / 32, n.m, selected));
      return colors.get(key);
    };
    drawGrid(lines, swatch);
    drawRuler(lines);
    drawKeys();
    drawVelocity(lines, swatch);
  }

  function drawGrid(lines, swatch) {
    const ctx = g2.grid;
    const { gw, gh } = sizes;
    const sx = scroller.scrollLeft;
    const sy = scroller.scrollTop;
    const px = S.px;
    const rh = S.rowH;
    ctx.clearRect(0, 0, gw, gh);

    const kitForGrid = kitNames();
    const r0 = Math.max(0, Math.floor(sy / rh));
    const r1 = Math.min(PITCHES - 1, Math.ceil((sy + gh) / rh));
    for (let r = r0; r <= r1; r++) {
      const pitch = PITCHES - 1 - r;
      const y = r * rh - sy;
      const kitRow = kitForGrid;
      ctx.fillStyle = kitRow ? (kitRow.has(pitch) ? T.gridRowWhite : T.gridRowOff) : isBlackKey(pitch) ? T.gridRowBlack : T.gridRowWhite;
      ctx.fillRect(0, y, gw, rh);
      if (S.scale && !kitRow) {
        const inScale = SCALES[S.scale.name].includes(((pitch - S.scale.root) % 12 + 12) % 12);
        ctx.fillStyle = inScale ? T.gridScale : T.gridScaleOff;
        ctx.fillRect(0, y, gw, rh);
      }
    }
    // horizontal lines
    ctx.lineWidth = 1;
    for (let r = r0; r <= r1 + 1; r++) {
      const pitch = PITCHES - r;
      const y = Math.round(r * rh - sy) + 0.5;
      const octave = pitch % 12 === 0;
      const edge = [0, 5].includes(pitch % 12) && !isBlackKey(pitch); // C/F boundaries (between white keys)
      ctx.strokeStyle = octave ? T.gridLineOct : edge ? T.gridLineEdge : T.gridLineRow;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(gw, y); ctx.stroke();
    }

    for (const { x, level } of lines) {
      ctx.strokeStyle = level === 'bar' ? T.gridLineBar : level === 'beat' ? T.gridLineBeat : level === 'step' ? T.gridLineStep : T.gridLineSub;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, gh); ctx.stroke();
    }

    // dim the area past the end of the pattern
    const endX = store.patternSteps(pat()) * px - sx;
    if (endX < gw) {
      ctx.fillStyle = T.gridShade;
      ctx.fillRect(Math.max(0, endX), 0, gw, gh);
      ctx.strokeStyle = rgba(T.accent, 0.55);
      ctx.beginPath(); ctx.moveTo(Math.round(endX) + 0.5, 0); ctx.lineTo(Math.round(endX) + 0.5, gh); ctx.stroke();
    }

    // ghost notes from other channels
    const cur = chan();
    if (S.ghosts) {
      for (const ch of store.project.channels) {
        if (ch === cur) continue;
        const list = pat().notes[ch.id];
        if (!list) continue;
        ctx.fillStyle = rgba(ch.color, 0.22);
        for (const n of list) {
          const x = n.s * px - sx;
          if (x > gw || x + n.l * px < 0) continue;
          const y = (PITCHES - 1 - n.p) * rh - sy;
          if (y < -rh || y > gh) continue;
          ctx.fillRect(x, y + 1, Math.max(2, n.l * px - 1), rh - 2);
        }
      }
    }

    // notes
    const kitLabels = kitForGrid;
    if (cur) {
      ctx.font = rh >= 16 ? '600 11px "Noto Sans", sans-serif' : '500 10px "Noto Sans", sans-serif';
      ctx.textBaseline = 'middle';
      for (const n of notes()) {
        const x = n.s * px - sx;
        const w = Math.max(3, n.l * px - 1);
        if (x > gw || x + w < 0) continue;
        const y = (PITCHES - 1 - n.p) * rh - sy;
        if (y < -rh || y > gh) continue;
        const sel = S.selection.has(n);
        const color = swatch(n, sel);
        ctx.fillStyle = color.body;
        if (w < 6 || rh < 8) {
          ctx.fillRect(x, y + 1, w, rh - 1);
          continue;
        }
        roundRect(ctx, x, y + 1, w, rh - 2, 2.5);
        ctx.fill();
        ctx.strokeStyle = color.border;
        ctx.lineWidth = sel ? 1.5 : 1;
        if (n.m) ctx.setLineDash([3, 2]);
        roundRect(ctx, x + 0.5, y + 1.5, w - 1, rh - 3, 2);
        ctx.stroke();
        if (n.m) ctx.setLineDash([]);
        ctx.fillStyle = color.label;
        let textX = Math.max(0, x) + 4;
        if (n.sl && rh >= 9 && w >= 14) { // slide notes: a ramp glyph at the front
          const gh = Math.min(rh - 5, 9);
          ctx.beginPath();
          ctx.moveTo(x + 3, y + rh / 2 + gh / 2);
          ctx.lineTo(x + 3 + gh, y + rh / 2 - gh / 2);
          ctx.lineTo(x + 3 + gh, y + rh / 2 + gh / 2);
          ctx.closePath();
          ctx.fill();
          textX += gh + 3;
        }
        const room = x + w - textX - 3;
        if (room > 11 && rh >= 13) {
          const pitch = noteName(n.p), kit = kitLabels?.get(n.p);
          const label = kit && ctx.measureText(kit).width <= room ? kit : pitch;
          if (ctx.measureText(label).width <= room) ctx.fillText(label, textX, y + rh / 2 + 0.5);
        }
      }
    }

    if (S.band) {
      const b = S.band;
      const x = Math.min(b.x0, b.x1) - sx;
      const y = Math.min(b.y0, b.y1) - sy;
      const w = Math.abs(b.x1 - b.x0);
      const hh = Math.abs(b.y1 - b.y0);
      ctx.fillStyle = T.selFill;
      ctx.fillRect(x, y, w, hh);
      ctx.strokeStyle = T.selLine;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, hh);
    }
  }

  function drawRuler(lines) {
    const ctx = g2.ruler;
    const { gw } = sizes;
    ctx.fillStyle = T.rulerA;
    ctx.fillRect(0, 0, gw, RULER_H);
    ctx.font = '10px "Noto Sans", sans-serif';
    ctx.textBaseline = 'middle';
    const bar = BAR(), beat = BEAT();
    for (const { x, step, level, label } of lines) {
      const height = level === 'bar' ? label ? 18 : 11 : level === 'beat' ? 9 : 4;
      ctx.strokeStyle = label ? T.rulerMajor : height > 4 ? T.rulerMinor : T.rulerTick;
      ctx.beginPath(); ctx.moveTo(x, RULER_H - height); ctx.lineTo(x, RULER_H); ctx.stroke();
      if (label) {
        ctx.fillStyle = T.rulerText;
        ctx.fillText(String(Math.round(step / bar) + 1), x + 4, 9);
      } else if (level === 'beat' && S.px * beat >= 60) {
        ctx.fillStyle = T.rulerTextDim;
        ctx.fillText(`${Math.floor(step / bar) + 1}.${Math.round((step % bar) / beat) + 1}`, x + 3, 9);
      }
    }
    ctx.strokeStyle = T.gridEdge;
    ctx.beginPath(); ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(gw, RULER_H - 0.5); ctx.stroke();
  }

  function drawKeys() {
    const ctx = g2.keys;
    const { gh } = sizes;
    const sy = scroller.scrollTop;
    const rh = S.rowH;
    ctx.clearRect(0, 0, KEYS_W, gh);
    ctx.fillStyle = T.keyBg;
    ctx.fillRect(0, 0, KEYS_W, gh);
    const r0 = Math.max(0, Math.floor(sy / rh));
    const r1 = Math.min(PITCHES - 1, Math.ceil((sy + gh) / rh));
    ctx.font = '10px "Noto Sans", sans-serif';
    ctx.textBaseline = 'middle';
    const kit = kitNames();
    if (kit) { drawKitKeys(ctx, kit, r0, r1, sy, rh); return; }
    // white keys first
    for (let r = r0; r <= r1; r++) {
      const pitch = PITCHES - 1 - r;
      if (isBlackKey(pitch)) continue;
      const y = r * rh - sy;
      const down = S.pressed.has(pitch);
      const grad = ctx.createLinearGradient(0, 0, KEYS_W, 0);
      grad.addColorStop(0, down ? T.keyDownA : T.keyWhiteA); grad.addColorStop(1, down ? T.keyDownB : T.keyWhiteB);
      ctx.fillStyle = grad;
      ctx.fillRect(0, y, KEYS_W, rh);
      ctx.strokeStyle = T.keyLine;
      ctx.beginPath(); ctx.moveTo(0, Math.round(y + rh) - 0.5); ctx.lineTo(KEYS_W, Math.round(y + rh) - 0.5); ctx.stroke();
      if (pitch % 12 === 0 || (down && rh >= 12)) {
        ctx.fillStyle = down ? readableInk(T.keyDownB, T.keyText) : T.keyText;
        ctx.fillText(noteName(pitch), KEYS_W - 24, y + rh / 2 + 0.5);
      }
    }
    for (let r = r0; r <= r1; r++) {
      const pitch = PITCHES - 1 - r;
      if (!isBlackKey(pitch)) continue;
      const y = r * rh - sy;
      const down = S.pressed.has(pitch);
      const grad = ctx.createLinearGradient(0, 0, KEYS_W * 0.62, 0);
      grad.addColorStop(0, down ? T.keyDownB : T.keyBlackA); grad.addColorStop(1, down ? T.keyDownA : T.keyBlackB);
      ctx.fillStyle = grad;
      ctx.fillRect(0, y + 1, KEYS_W * 0.62, rh - 1);
      if (down && rh >= 12) {
        ctx.fillStyle = readableInk(T.keyDownA, T.keyText);
        ctx.fillText(noteName(pitch), 5, y + rh / 2 + 0.5);
      }
    }
    ctx.strokeStyle = T.gridEdge;
    ctx.beginPath(); ctx.moveTo(KEYS_W - 0.5, 0); ctx.lineTo(KEYS_W - 0.5, gh); ctx.stroke();
  }

  function drawKitKeys(ctx, kit, r0, r1, sy, rh) {
    for (let r = r0; r <= r1; r++) {
      const pitch = PITCHES - 1 - r;
      const y = r * rh - sy;
      const name = kit.get(pitch);
      const down = S.pressed.has(pitch);
      ctx.fillStyle = down ? T.keyDownB : name ? T.kitKey : T.kitKeyOff;
      ctx.fillRect(0, y, KEYS_W, rh);
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.fillRect(0, Math.round(y + rh) - 1, KEYS_W, 1);
      if (name && rh >= 11) {
        ctx.fillStyle = readableInk(down ? T.keyDownB : T.kitKey, T.keyText);
        ctx.fillText(name, 6, y + rh / 2 + 0.5, KEYS_W - 10);
      }
    }
    ctx.strokeStyle = T.gridEdge;
    ctx.beginPath(); ctx.moveTo(KEYS_W - 0.5, 0); ctx.lineTo(KEYS_W - 0.5, sizes.gh); ctx.stroke();
  }

  function drawVelocity(lines, swatch) {
    const ctx = g2.vel;
    const { gw } = sizes;
    const sx = scroller.scrollLeft;
    const px = S.px;
    ctx.clearRect(0, 0, gw, VEL_H);
    ctx.fillStyle = T.gridBg;
    ctx.fillRect(0, 0, gw, VEL_H);
    for (const { x, level } of lines) {
      ctx.strokeStyle = level === 'bar' ? T.gridLineBar : level === 'beat' ? T.gridLineBeat : level === 'step' ? T.gridLineStep : T.gridLineSub;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, VEL_H); ctx.stroke();
    }
    const endX = store.patternSteps(pat()) * px - sx;
    if (endX < gw) { ctx.fillStyle = T.gridShade; ctx.fillRect(Math.max(0, endX), 0, gw, VEL_H); }
    const cur = chan();
    if (!cur) return;
    const lane = LANES[S.lane];
    const yOf = (val) => VEL_H - 8 - ((val - lane.min) / (lane.max - lane.min)) * (VEL_H - 16);
    const base = lane.center ? yOf((lane.min + lane.max) / 2) : VEL_H - 4;
    if (lane.center) {
      ctx.strokeStyle = T.gridLineBar;
      ctx.beginPath(); ctx.moveTo(0, Math.round(base) + 0.5); ctx.lineTo(gw, Math.round(base) + 0.5); ctx.stroke();
    }
    for (const n of notes()) {
      const x = Math.round(n.s * px - sx) + 0.5;
      if (x < -4 || x > gw + 4) continue;
      const top = yOf(lane.get(n));
      const sel = S.selection.has(n);
      const color = swatch(n, sel);
      ctx.strokeStyle = color.body;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, top); ctx.stroke();
      ctx.fillStyle = color.body;
      ctx.beginPath(); ctx.arc(x, top, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = color.border; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.lineWidth = 1;
  }

  // ---------------------------------------------------------- interaction
  const world = (e) => {
    const r = scroller.getBoundingClientRect();
    return { x: e.clientX - r.left + scroller.scrollLeft, y: e.clientY - r.top + scroller.scrollTop, vx: e.clientX - r.left, vy: e.clientY - r.top };
  };
  const onScrollbar = (e) => {
    const r = scroller.getBoundingClientRect();
    return e.clientX - r.left > scroller.clientWidth || e.clientY - r.top > scroller.clientHeight;
  };
  const pitchAt = (y) => clamp(PITCHES - 1 - Math.floor(y / S.rowH), 0, PITCHES - 1);

  function noteAt(x, y) {
    const list = notes();
    const row = pitchAt(y);
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      if (n.p !== row) continue;
      const x0 = n.s * S.px;
      const x1 = x0 + Math.max(n.l * S.px, 5);
      if (x >= x0 && x <= x1) return n;
    }
    return null;
  }
  const onRightEdge = (n, x) => {
    const x1 = (n.s + n.l) * S.px;
    return x1 - x <= 6 && n.l * S.px > 10;
  };

  let notesDirty = false;
  function emitNotes() {
    if (notesDirty) return;
    notesDirty = true;
    requestAnimationFrame(() => { notesDirty = false; store.emit('notes'); });
  }

  let drag = null;
  // Checkpoints are taken lazily — right before a tool's first real change — so clicks that change nothing
  // (erase on empty space, mute without a hit, grabbing a note without moving it) leave no undo step behind.
  const ensureCheckpoint = () => { if (!drag.cp) { store.checkpoint(); drag.cp = true; } };
  scroller.addEventListener('contextmenu', (e) => e.preventDefault());
  scroller.addEventListener('pointerdown', (e) => {
    if (onScrollbar(e)) return;
    root.focus({ preventScroll: true });
    const ch = chan();
    if (!ch) return;
    const w = world(e);
    const step = w.x / S.px;
    const pitch = pitchAt(w.y);
    const hit = noteAt(w.x, w.y);
    const sz = e.altKey ? 0 : snap();
    let tool = S.tool;
    if (e.button === 2) tool = 'erase';
    else if (e.ctrlKey || e.metaKey) tool = 'select';
    scroller.setPointerCapture(e.pointerId);

    if (tool === 'erase' || tool === 'delete') {
      drag = { type: 'erase', cp: false };
      eraseAt(w);
      return;
    }

    if (tool === 'mute') {
      drag = { type: 'mute', done: new Set(), cp: false };
      if (hit) { ensureCheckpoint(); hit.m = !hit.m; drag.done.add(hit); emitNotes(); invalidate(); }
      return;
    }
    if (tool === 'slice') {
      if (!hit) return;
      const at = snapRound(step, sz || 0.25);
      if (at <= hit.s + 0.01 || at >= hit.s + hit.l - 0.01) return;
      store.checkpoint();
      const tail = { ...hit, s: at, l: hit.s + hit.l - at };
      hit.l = at - hit.s;
      store.notesOf(pat(), chan().id).push(tail);
      emitNotes(); invalidate();
      return;
    }

    if (hit) {
      if (!S.selection.has(hit)) { if (!e.shiftKey) S.selection.clear(); S.selection.add(hit); }
      else if (e.shiftKey) { S.selection.delete(hit); invalidate(); return; }
      const sel = [...S.selection];
      if (onRightEdge(hit, w.x)) {
        drag = { type: 'resize', anchor: step, orig: sel.map((n) => ({ n, l: n.l })), primary: hit, cp: false };
      } else {
        drag = { type: 'move', anchor: step, anchorPitch: pitch, bounds: noteBounds(sel), orig: sel.map((n) => ({ n, s: n.s, p: n.p })), primary: hit, lastPitch: pitch, cp: false };
        playPreview(ch, hit.p, hit.v);
      }
      invalidate();
      return;
    }

    if (tool === 'select') {
      if (!e.shiftKey) S.selection.clear();
      drag = { type: 'band', base: new Set(S.selection) };
      S.band = { x0: w.x, y0: w.y, x1: w.x, y1: w.y };
      invalidate();
      return;
    }

    // draw: create a note
    S.selection.clear();
    store.checkpoint();
    const len = S.lastLen ?? (snap() || 1);
    const start = Math.max(0, snapFloor(step, sz));
    const pitches = (S.chord ? CHORDS[S.chord] : [0]).map((i) => pitch + i).filter((p) => p < PITCHES);
    const made = pitches.map((p) => store.addNote(pat(), ch.id, { p, s: start, l: len, v: 0.78, sl: S.slide }));
    made.forEach((n) => S.selection.add(n));
    drag = { type: 'resize', anchor: step, orig: made.map((n) => ({ n, l: n.l })), primary: made[0], created: true, cp: true };
    for (const p of pitches) playPreview(ch, p, 0.78, true);
    updateSpacer();
    emitNotes();
    invalidate();
  });

  scroller.addEventListener('pointerleave', () => { pointer = null; });
  scroller.addEventListener('pointermove', (e) => {
    const w = world(e);
    pointer = { x: w.vx, y: w.vy };
    if (!drag) {
      // cursor hints
      const hit = onScrollbar(e) ? null : noteAt(w.x, w.y);
      scroller.style.cursor = hit && onRightEdge(hit, w.x) ? 'ew-resize' : hit ? 'grab' : S.tool === 'draw' ? 'crosshair' : 'default';
      return;
    }
    const step = w.x / S.px;
    const sz = e.altKey ? 0 : snap();
    if (drag.type === 'move') {
      let ds = snapRound(step - drag.anchor, sz);
      const dp = pitchAt(w.y) - drag.anchorPitch;
      const { start, low, high } = drag.bounds;
      ds = Math.max(ds, -start);
      const dpc = clamp(dp, -low, PITCHES - 1 - high);
      if (ds !== 0 || dpc !== 0) ensureCheckpoint();
      for (const o of drag.orig) { o.n.s = o.s + ds; o.n.p = o.p + dpc; }
      if (drag.primary.p !== drag.lastPitch) { drag.lastPitch = drag.primary.p; playPreview(chan(), drag.primary.p, drag.primary.v); }
      store.normalizePattern(pat());
      updateSpacer();
    } else if (drag.type === 'resize') {
      const delta = step - drag.anchor;
      const len = drag.orig.map((o) => Math.max(sz || MIN_LEN, snapRound(o.l + delta, sz || 0.0625)));
      if (len.some((l, i) => l !== drag.orig[i].l)) ensureCheckpoint();
      drag.orig.forEach((o, i) => { o.n.l = len[i]; });
      S.lastLen = drag.primary.l;
      store.normalizePattern(pat());
      updateSpacer();
    } else if (drag.type === 'band') {
      S.band.x1 = w.x; S.band.y1 = w.y;
      const x0 = Math.min(S.band.x0, S.band.x1) / S.px, x1 = Math.max(S.band.x0, S.band.x1) / S.px;
      const p1 = pitchAt(Math.min(S.band.y0, S.band.y1)), p0 = pitchAt(Math.max(S.band.y0, S.band.y1));
      S.selection = new Set(drag.base);
      for (const n of notes()) if (n.s < x1 && n.s + n.l > x0 && n.p >= p0 && n.p <= p1) S.selection.add(n);
    } else if (drag.type === 'erase') {
      eraseAt(w);
    } else if (drag.type === 'mute') {
      const hit = noteAt(w.x, w.y);
      if (hit && !drag.done.has(hit)) { ensureCheckpoint(); hit.m = !hit.m; drag.done.add(hit); }
    }
    emitNotes();
    invalidate();
  });

  const endDrag = () => {
    if (!drag) return;
    if ((drag.type === 'move' || drag.type === 'resize') && drag.cp) { store.dirty = true; } // cp: something actually changed
    drag = null;
    S.band = null;
    invalidate();
    emitNotes();
  };
  scroller.addEventListener('pointerup', endDrag);
  scroller.addEventListener('pointercancel', endDrag);

  function eraseAt(w) {
    const hit = noteAt(w.x, w.y);
    if (!hit) return;
    ensureCheckpoint();
    const list = notes();
    list.splice(list.indexOf(hit), 1);
    S.selection.delete(hit);
    emitNotes();
    invalidate();
  }

  let previewVoices = [];
  function playPreview(ch, pitch, vel, keepOthers = false) {
    if (!keepOthers) { for (const v of previewVoices) v?.release(engine.ctx.currentTime); previewVoices = []; }
    S.pressed.add(pitch);
    previewVoices.push(engine.preview(ch, pitch, vel, 0.35));
    setTimeout(() => { S.pressed.delete(pitch); invalidate(); }, 220);
  }

  scroller.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey || e.altKey) || !e.deltaY) return;
    e.preventDefault();
    const { vx, vy } = world(e);
    if (e.shiftKey || e.altKey) zoom(1, vx, e.deltaY < 0 ? 2 : -2, vy);
    else zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, vx);
  }, { passive: false });
  scroller.addEventListener('scroll', invalidate);
  appearance.on('change', invalidate);

  // piano keys: click to audition
  let keyHeld = null;
  cKeys.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const ch = chan();
    if (!ch) return;
    root.focus({ preventScroll: true });
    cKeys.setPointerCapture(e.pointerId);
    const y = e.offsetY + scroller.scrollTop;
    const pitch = pitchAt(y);
    engine.ensure();
    keyHeld = { pitch, voice: engine.playNote(ch, pitch, 0.8, engine.ctx.currentTime, Infinity) };
    S.pressed.add(pitch);
    invalidate();
  });
  cKeys.addEventListener('pointermove', (e) => {
    if (!keyHeld) return;
    const pitch = pitchAt(e.offsetY + scroller.scrollTop);
    if (pitch === keyHeld.pitch) return;
    keyHeld.voice?.release(engine.ctx.currentTime);
    S.pressed.delete(keyHeld.pitch);
    keyHeld = { pitch, voice: engine.playNote(chan(), pitch, 0.8, engine.ctx.currentTime, Infinity) };
    S.pressed.add(pitch);
    invalidate();
  });
  const releaseKey = () => {
    if (!keyHeld) return;
    keyHeld.voice?.release(engine.ctx.currentTime);
    S.pressed.delete(keyHeld.pitch);
    keyHeld = null;
    invalidate();
  };
  cKeys.addEventListener('pointerup', releaseKey);
  cKeys.addEventListener('pointercancel', releaseKey);
  cKeys.addEventListener('wheel', (e) => { scroller.scrollTop += e.deltaY; }, { passive: true });

  // ruler: click to move the playhead
  let rulerDrag = null, seekNotice = null;
  const seekFromRuler = (e) => {
    if (rulerDrag?.id !== e.pointerId) return;
    const step = snapRound(Math.max(0, (e.offsetX + scroller.scrollLeft) / S.px), e.altKey ? 0 : snap());
    if (rulerDrag.step === step) return;
    rulerDrag.step = step;
    seekNotice?.close();
    if (transport.seekPattern(step, rulerDrag.anchor)) return;
    const pattern = pat();
    seekNotice = showToast('No audible song clip contains this step.', {
      action: 'Use Pattern mode',
      onAction: () => {
        if (pattern !== pat()) return;
        transport.setMode('pattern');
        transport.seek(step);
      },
    });
  };
  cRuler.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    cRuler.setPointerCapture(e.pointerId);
    rulerDrag = { id: e.pointerId, anchor: transport.position() };
    seekFromRuler(e);
  });
  cRuler.addEventListener('pointermove', seekFromRuler);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    cRuler.addEventListener(type, () => { rulerDrag = null; });
  }

  // velocity lane
  let velDrag = null;
  const setVelFromPointer = (e) => {
    const r = cVel.getBoundingClientRect();
    const x = e.clientX - r.left + scroller.scrollLeft;
    const y = e.clientY - r.top;
    const lane = LANES[S.lane];
    const v = clamp(lane.min + (1 - (y - 8) / (VEL_H - 16)) * (lane.max - lane.min), lane.min, lane.max);
    let best = null, bd = 9;
    for (const n of notes()) {
      const d = Math.abs(n.s * S.px - x);
      if (d < bd) { bd = d; best = n; }
    }
    const targets = best && S.selection.has(best) && S.selection.size > 1 ? [...S.selection] : best ? [best] : [];
    const n = best || velDrag?.note;
    if (!n) return;
    velDrag.note = n;
    if (lane.get(n) === v) return;
    // one undo step per drag: checkpoint just before the first value actually changes (clicks on empty
    // lane space change nothing and must leave no undo step)
    if (!velDrag.cp) { store.checkpoint(); velDrag.cp = true; }
    if (targets.length > 1) { const delta = v - lane.get(n); for (const t of targets) lane.set(t, clamp(lane.get(t) + delta, lane.min, lane.max)); }
    else lane.set(n, v);
    hint.set(`${lane.label}: ${lane.fmt(lane.get(n))}`);
    emitNotes();
    invalidate();
  };
  cVel.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    root.focus({ preventScroll: true });
    cVel.setPointerCapture(e.pointerId);
    velDrag = { cp: false };
    setVelFromPointer(e);
  });
  cVel.addEventListener('pointermove', (e) => { if (velDrag) setVelFromPointer(e); });
  cVel.addEventListener('pointerup', () => { velDrag = null; hint.clear(); });
  cVel.addEventListener('pointercancel', () => { velDrag = null; hint.clear(); });

  // ------------------------------------------------------------ note tools
  /** Velocities must stay in 0.02..1: files can carry 0 or garbage velocities, and NaN would even break JSON saves. */
  const fixVelocities = (list) => { for (const n of list) n.v = clampVelocity(n.v); };
  // Note records are flat. Compare values directly, stopping at the first difference.
  const sameNotes = (a, b) => a.length === b.length && a.every((note, i) => {
    const other = b[i];
    for (const key in note) if (note[key] !== other[key]) return false;
    for (const key in other) if (!(key in note)) return false;
    return true;
  });
  /** Run `fn(list)` on the selected notes (or all notes) as one undo step. Edits that change nothing leave no undo step. */
  function edit(fn) {
    const target = S.selection.size ? [...S.selection] : notes();
    if (!target.length || !chan()) return;
    const probe = target.map((n) => ({ ...n }));
    fn(probe);
    fixVelocities(probe);
    if (sameNotes(probe, target)) return;
    store.checkpoint();
    // Apply the exact result we compared (including random edits), preserving selection references.
    target.forEach((n, i) => {
      for (const key in n) if (!(key in probe[i])) delete n[key];
      Object.assign(n, probe[i]);
    });
    store.normalizePattern(pat());
    updateSpacer(); emitNotes(); invalidate();
  }
  function removeNotes(list) {
    const kill = new Set(list);
    const ch = chan();
    if (!ch) return;
    pat().notes[ch.id] = notes().filter((n) => !kill.has(n));
    for (const n of kill) S.selection.delete(n);
  }
  /** Replace the selected notes (or all) with `fn(list)` as one undo step; the new notes end up selected. */
  function transform(fn) {
    const target = S.selection.size ? [...S.selection] : notes();
    if (!target.length || !chan()) return;
    let made;
    try { made = fn(target); }
    catch (err) { messageDialog('Could not edit notes', err.message); return; }
    if (!made || !made.length) return;
    fixVelocities(made);
    if (sameNotes(made, target)) return;
    store.checkpoint();
    removeNotes(target);
    const list = store.notesOf(pat(), chan().id);
    S.selection.clear();
    for (const n of made) { list.push(n); S.selection.add(n); }
    store.normalizePattern(pat());
    updateSpacer(); emitNotes(); invalidate();
  }
  const RATES = [[0.5, '1/32'], [1, '1/16 (step)'], [2, '1/8'], [4 / 3, '1/8 triplet'], [4, '1/4 (beat)'], [8, '1/2']];
  const hasNotes = () => (S.selection.size || notes().length) && chan();
  const arpState = { rate: 1, pattern: 'up', gate: 0.9, octaves: 1 };
  async function arpDialog() {
    if (!hasNotes()) return;
    const v = await formDialog('Arpeggiate', [
      { key: 'pattern', label: 'Direction', value: arpState.pattern, options: [['up', 'Up'], ['down', 'Down'], ['updown', 'Up and down'], ['downup', 'Down and up'], ['random', 'Random']] },
      { key: 'rate', label: 'Rate', value: arpState.rate, options: RATES },
      { key: 'gate', label: 'Gate (note length)', value: arpState.gate, options: [[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [0.9, '90%'], [1, '100%']] },
      { key: 'octaves', label: 'Octaves', value: arpState.octaves, options: [[1, '1'], [2, '2'], [3, '3']] },
    ], 'Arpeggiate', 'Each chord (notes that start together) becomes a run of its notes until the chord ends.');
    if (!v) return;
    Object.assign(arpState, v);
    transform((list) => arpeggiate(list, { ...v, seed: Math.floor(Math.random() * 1e9) }));
  }
  const strumState = { spread: 0.5, direction: 'up', taper: 0.15 };
  async function strumDialog() {
    if (!hasNotes()) return;
    const v = await formDialog('Strum', [
      { key: 'direction', label: 'Direction', value: strumState.direction, options: [['up', 'Up (low note first)'], ['down', 'Down (high note first)']] },
      { key: 'spread', label: 'Spread (steps)', value: strumState.spread, min: 0, max: 16, step: 0.05 },
      { key: 'taper', label: 'Velocity taper', value: strumState.taper, options: [[0, 'None'], [0.15, 'Slight'], [0.35, 'Strong']] },
    ], 'Strum');
    if (!v) return;
    Object.assign(strumState, v);
    transform((list) => strum(list, v));
  }
  async function chopDialog() {
    if (!hasNotes()) return;
    const v = await formDialog('Chop', [{ key: 'size', label: 'Piece length', value: snap() && snap() <= 8 ? snap() : 1, options: RATES }], 'Chop');
    if (v) transform((list) => chop(list, v.size));
  }
  async function limitDialog() {
    if (!hasNotes()) return;
    const keys = Array.from({ length: 97 }, (_, i) => [i + 12, noteName(i + 12)]);
    const v = await formDialog('Limit to range', [
      { key: 'lo', label: 'Lowest key', value: 48, options: keys },
      { key: 'hi', label: 'Highest key', value: 84, options: keys },
    ], 'Limit', 'Notes outside the range move by octaves until they fit.');
    if (!v) return;
    if (v.hi - v.lo < 11) { messageDialog('Limit to range', 'The range must span at least an octave.'); return; }
    transform((list) => limitRange(list, v.lo, v.hi));
  }
  const quantize = (startsOnly = false) => edit((list) => {
    const q = snap() || 1;
    for (const n of list) { n.s = Math.max(0, snapRound(n.s, q)); if (!startsOnly) n.l = Math.max(q, snapRound(n.l, q)); }
  });
  // each note lasts until the next note start (chords share the same next start)
  const legato = () => edit(quickLegato);
  const transpose = (semis) => edit((list) => {
    const { low: lo, high: hi } = noteBounds(list);
    const d = clamp(semis, -lo, PITCHES - 1 - hi);
    for (const n of list) n.p += d;
  });
  const randomize = () => edit((list) => { for (const n of list) n.v = clamp(n.v + (Math.random() * 2 - 1) * 0.15, 0.05, 1); });
  const humanize = () => edit((list) => { for (const n of list) n.s = Math.max(0, n.s + (Math.random() * 2 - 1) * 0.06); });
  function duplicate() {
    const sel = S.selection.size ? [...S.selection] : [...notes()];
    if (!sel.length || !chan()) return;
    store.checkpoint();
    const { start: min, end: max } = noteBounds(sel);
    const q = snap() || 1;
    const span = Math.max(q, Math.ceil((max - min) / q - 1e-6) * q);
    S.selection.clear();
    for (const n of sel) S.selection.add(store.addNote(pat(), chan().id, { ...n, s: n.s + span, v: clampVelocity(n.v) }));
    updateSpacer(); emitNotes(); invalidate();
  }

  // ---------------------------------------------------------------- MIDI file drop
  // like FL Studio: a .mid dropped on the piano roll becomes notes of the channel being edited (all its tracks merged,
  // drums left out unless that is all there is), placed where it was dropped
  scroller.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  scroller.addEventListener('drop', async (e) => {
    const file = [...e.dataTransfer.files].find((f) => /\.(mid|midi|rmi)$/i.test(f.name));
    if (!file || !chan()) return;
    e.preventDefault();
    e.stopPropagation();
    let midi;
    try { midi = parseMidi(await file.arrayBuffer()); } catch (err) { messageDialog('Could not read MIDI file', err.message); return; }
    const all = midi.tracks.flatMap((t) => t.notes);
    const tonal = all.filter((n) => n.ch !== 9);
    const list = tonal.length ? tonal : all;
    if (!list.length) { messageDialog('Could not read MIDI file', 'The file contains no notes.'); return; }
    const at = Math.max(0, snapFloor(world(e).x / S.px, snap() || BAR()));
    const toStep = (tick) => (tick / midi.division) * 4;
    store.checkpoint();
    S.selection.clear();
    for (const n of list) {
      const st = toStep(n.tick);
      const made = store.addNote(pat(), chan().id, { p: n.key, s: Math.round((at + st) * 1000) / 1000, l: Math.max(0.0625, Math.round((toStep(n.tick + n.dur) - st) * 1000) / 1000), v: Math.max(0.02, n.vel / 127) });
      S.selection.add(made);
    }
    updateSpacer(); emitNotes(); invalidate();
  });

  // ---------------------------------------------------------------- keyboard
  root.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const sel = [...S.selection];
    const key = e.key.toLowerCase();
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (!ctrl && !e.altKey && ['PageUp', 'PageDown'].includes(e.key)) {
      handled();
      zoom(e.key === 'PageUp' ? 1.3 : 1 / 1.3, pointer?.x);
    } else if (!ctrl && !e.altKey && e.shiftKey && ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'KeyZ'].includes(e.code)) {
      handled();
      const scale = { Digit1: 8, Digit2: 24, Digit3: 64 }[e.code];
      if (scale) zoom(scale / S.px, pointer?.x);
      else if (e.code === 'Digit4' && previousView) setView(previousView);
      else fitView(e.code !== 'Digit4');
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!sel.length) return;
      handled();
      store.checkpoint();
      removeNotes(sel);
      emitNotes(); invalidate();
    } else if (ctrl && key === 'a') {
      handled();
      S.selection = new Set(notes());
      invalidate();
    } else if (ctrl && key === 'd') {
      handled();
      S.selection.clear();
      invalidate();
    } else if (ctrl && (key === 'c' || key === 'x')) {
      if (!sel.length) return;
      handled();
      const min = noteBounds(sel).start;
      S.clipboard = sel.map((n) => ({ ...n, s: n.s - min }));
      if (key === 'x') {
        store.checkpoint();
        removeNotes(sel);
        emitNotes(); invalidate();
      }
    } else if (ctrl && key === 'v') {
      if (!S.clipboard.length || !chan()) return;
      handled();
      store.checkpoint();
      const at = transport.playing ? transport.patternPlayhead().pos : scroller.scrollLeft / S.px;
      const start = snapFloor(at, snap() || 1);
      S.selection.clear();
      for (const c of S.clipboard) S.selection.add(store.addNote(pat(), chan().id, { ...c, s: c.s + start, v: clampVelocity(c.v) }));
      updateSpacer(); emitNotes(); invalidate();
    } else if (ctrl && key === 'b') {
      handled();
      duplicate();
    } else if (ctrl && key === 'q') {
      handled();
      quantize();
    } else if (ctrl && key === 'l') {
      handled();
      legato();
    } else if (ctrl && key === 'g') {
      handled();
      transform((list) => glue(list));
    } else if (e.altKey && key === 'r') {
      handled();
      randomize();
    } else if (e.altKey && !ctrl && key === 'a') {
      handled();
      arpDialog();
    } else if (e.altKey && !ctrl && key === 's') {
      handled();
      strumDialog();
    } else if (e.altKey && !ctrl && key === 'u') {
      handled();
      chopDialog();
    } else if (e.key === 'Escape') {
      S.selection.clear(); invalidate();
    } else if (e.key.startsWith('Arrow') && sel.length) {
      handled();
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
      if (vertical) { transpose((e.key === 'ArrowUp' ? 1 : -1) * (ctrl || e.shiftKey ? 12 : 1)); return; }
      const sz = snap() || 0.25;
      const minS = noteBounds(sel).start;
      const d = e.key === 'ArrowLeft' ? -Math.min(sz, minS) : sz;
      if (d) { // at the pattern start, ArrowLeft has nothing to do — no undo step for it
        store.checkpoint();
        for (const n of sel) n.s += d;
        store.normalizePattern(pat());
        updateSpacer(); emitNotes(); invalidate();
      }
    }
  });

  // ---------------------------------------------------------------- wiring
  function refreshTitle() {
    const ch = chan();
    chanBtn.setAttribute('aria-label', `Piano roll channel, ${ch?.name || 'none'}`);
    chanLabel.textContent = ch ? ch.name : '(no channel)';
    chanSwatch.style.background = ch ? ch.color : 'transparent';
  }
  let shownPattern = pat();
  const onSelection = (reset = false) => {
    S.selection.clear();
    refreshTitle();
    updateSpacer();
    if (reset || shownPattern.id !== pat().id) {
      previousView = null;
      firstLayout = true;
      if (win.visible) layout();
    } else if (win.visible) {
      const { low, high } = noteBounds(notes());
      if (low <= high && ((MAX_PITCH - high) * S.rowH > scroller.scrollTop + sizes.gh || (PITCHES - low) * S.rowH < scroller.scrollTop)) {
        scroller.scrollTop = centeredPitch((low + high) / 2, S.rowH, sizes.gh);
      }
    }
    shownPattern = pat();
    invalidate();
  };
  store.on('selection', () => onSelection());
  store.on('project', (event) => onSelection(!event?.history));
  store.on('channels', () => { refreshTitle(); invalidate(); });
  store.on('notes', () => {
    // drop selected notes that no longer exist
    const live = new Set(notes());
    for (const n of S.selection) if (!live.has(n)) S.selection.delete(n);
    updateSpacer(); invalidate();
  });
  store.on('patterns', () => { refreshTitle(); updateSpacer(); invalidate(); });
  app.on('pianoJump', ({ step, pitch }) => {
    layout();
    openingView = null;
    scroller.scrollLeft = step * S.px - sizes.gw / 2;
    scroller.scrollTop = centeredPitch(pitch ?? chan()?.rootPitch ?? 60, S.rowH, sizes.gh);
    invalidate();
  });
  app.on('snap', invalidate);
  app.on('keyboardNote', ({ pitch, on }) => { on ? S.pressed.add(pitch) : S.pressed.delete(pitch); invalidate(); });
  win.on('show', () => { layout(); invalidate(); });
  refreshTitle();

  function update() {
    if (!win.visible) return;
    const { pos, ghost } = transport.patternPlayhead();
    playhead.classList.toggle('ghost', ghost);
    playhead.style.display = 'block';
    const x = pos * S.px - scroller.scrollLeft;
    const vw = scroller.clientWidth;
    // follow the real playhead; the dimmed marker never drags the grid around
    if (!ghost && transport.playing && (x > vw - 30 || x < 0)) scroller.scrollLeft = Math.max(0, pos * S.px - 60);
    const vx = pos * S.px - scroller.scrollLeft;
    playhead.style.display = vx < 0 || vx > vw ? 'none' : 'block';
    playhead.style.transform = `translateX(${vx + KEYS_W}px)`;
  }

  return { win, update };
}
