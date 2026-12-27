import { clamp, MAX_PITCH, noteName } from '../util.js';
import {
  noteBounds, quantizeNotes, rotateNotes, discardLengths, humanizeNotes, arpeggiate, strum, chop, flam,
  snapToScale, velocityRamp, articulate, limitRange, quickLegato, glue, flipHorizontal, flipVertical,
} from '../notetools.js';
import { rng } from '../agent/music/theory.js';
import { notePreview } from './notepreview.js';
import { showMenuBelow } from './menu.js';
import { showToast } from './toast.js';

const RATES = [
  [1 / 6, '1/6 step'], [0.25, '1/4 step'], [1 / 3, '1/3 step'], [0.5, '1/32'], [2 / 3, '1/16 triplet'],
  [1, '1/16 (step)'], [4 / 3, '1/8 triplet'], [2, '1/8'], [4, '1/4'], [8, '1/2'], [16, 'Whole note'],
];
const seed = () => 1 + Math.floor(Math.random() * 999999);
const copies = (list) => list.map((n) => ({ ...n }));
const seedField = () => ({ key: 'seed', label: 'Random seed', value: seed(), min: 1, max: 1000000, step: 1 });

export function installPianoTools({ button, store, S, events, notes, snap, scales, properties, duplicate, edit, transform, sameNotes, setGhosts, invalidate }) {
  const targets = () => S.selection.size ? [...S.selection] : notes();
  const size = () => snap() || 1;
  const rates = () => RATES.some(([v]) => v === size()) ? RATES : [[size(), 'Current grid'], ...RATES];
  const arp = { rate: 1, pattern: 'up', gate: 0.9, octaves: 1 };
  const strumming = { spread: 0.5, direction: 'up', taper: 0.15 };

  // Keep a private copy for the preview. A modal can outlive a channel
  // change, undo or concurrent controller/agent edit.
  async function preview(title, fields, process, description = '', remember) {
    const pattern = store.currentPattern, channel = store.selectedChannel;
    const bar = store.barSteps, beat = store.beatSteps;
    const target = [...targets()];
    if (!target.length || !channel) return;
    const before = copies(target);
    let result;
    try { result = await notePreview({ title, fields, before, beat, bar, process, description }); }
    catch (err) { showToast(err.message); return; }
    if (!result) return;
    const current = targets();
    if (channel !== store.selectedChannel || pattern !== store.currentPattern || bar !== store.barSteps || beat !== store.beatSteps ||
        current.length !== target.length || current.some((n, i) => n !== target[i]) || !sameNotes(current, before)) {
      showToast('The notes changed while previewing. Open the tool again to review them.');
      return;
    }
    if (remember) for (const key of Object.keys(remember)) remember[key] = result.values[key];
    transform(() => result.after);
  }

  const quantize = (startsOnly = false) => edit((list) => quantizeNotes(list, size(), { startsOnly }));
  const quantizeDialog = () => preview('Quantize', [
    { key: 'grid', label: 'Grid', value: size(), options: rates() },
    { key: 'strength', label: 'Strength (%)', min: 0, max: 100, value: 100 },
    { key: 'swing', label: 'Grid swing (%)', min: 0, max: 95, value: 0 },
    { key: 'mode', label: 'Adjust', value: 'start', options: [['start', 'Start times only'], ['both', 'Start times and lengths']] },
  ], (list, v) => {
    const after = copies(list);
    quantizeNotes(after, v.grid, { strength: v.strength / 100, swing: v.swing / 100, startsOnly: v.mode === 'start' });
    return after;
  }, 'Swing delays every other grid line. The project’s playback swing is applied separately.');

  const humanize = () => preview('Humanize', [
    { key: 'timing', label: 'Timing (steps)', value: 0.06, min: 0, max: 4 },
    { key: 'velocity', label: 'Velocity (%)', value: 10, min: 0, max: 100 },
    { key: 'pan', label: 'Pan (%)', value: 0, min: 0, max: 100 },
    seedField(),
  ], (list, v) => {
    const after = copies(list);
    humanizeNotes(after, rng(v.seed).next, { timing: v.timing, velocity: v.velocity / 100, pan: v.pan / 100 });
    return after;
  }, 'Each value sets the maximum change in either direction. Change the seed for another take.');

  const arpDialog = () => preview('Arpeggiate', [
    { key: 'pattern', label: 'Direction', value: arp.pattern, options: [['up', 'Up'], ['down', 'Down'], ['updown', 'Up and down'], ['downup', 'Down and up'], ['random', 'Random']] },
    { key: 'rate', label: 'Rate', value: arp.rate, options: RATES },
    { key: 'gate', label: 'Gate', value: arp.gate, options: [[0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [0.9, '90%'], [1, '100%']] },
    { key: 'octaves', label: 'Octaves', value: arp.octaves, options: [[1, '1'], [2, '2'], [3, '3']] },
    seedField(),
  ], arpeggiate, 'Turn simultaneous notes into a sequence that lasts as long as the chord.', arp);

  const strumDialog = () => preview('Strum', [
    { key: 'direction', label: 'Direction', value: strumming.direction, options: [['up', 'Up (low note first)'], ['down', 'Down (high note first)']] },
    { key: 'spread', label: 'Spread (steps)', value: strumming.spread, min: 0, max: 16, step: 0.05 },
    { key: 'taper', label: 'Velocity taper', value: strumming.taper, options: [[0, 'None'], [0.15, 'Slight'], [0.35, 'Strong']] },
  ], strum, 'Spread the attacks of a chord while keeping its release in place.', strumming);

  const chopDialog = () => preview('Chop', [
    { key: 'size', label: 'Piece length', value: size(), options: rates() },
  ], (list, v) => chop(list, v.size));

  function limitDialog() {
    const keys = Array.from({ length: MAX_PITCH + 1 }, (_, i) => [i, noteName(i)]);
    preview('Limit to range', [
      { key: 'lo', label: 'Lowest key', value: 48, options: keys },
      { key: 'hi', label: 'Highest key', value: 84, options: keys },
    ], (list, v) => {
      if (v.hi - v.lo < 11) throw new RangeError('Choose at least 12 keys.');
      return limitRange(list, v.lo, v.hi);
    }, 'Notes outside the range move by octaves until they fit.');
  }

  const transpose = (semis) => edit((list) => {
    const { low, high } = noteBounds(list);
    const delta = clamp(semis, -low, MAX_PITCH - high);
    for (const n of list) n.p += delta;
  });
  const rotate = (dir) => edit((list) => rotateNotes(list, dir * size(), store.barSteps));
  const shorten = () => edit((list) => discardLengths(list, size()));
  const randomize = () => edit((list) => humanizeNotes(list, rng(seed()).next, { timing: 0, velocity: 0.15 }));
  const legato = () => edit(quickLegato);
  const join = () => transform(glue);
  const select = (fn) => { S.selection = new Set(notes().filter(fn)); invalidate(); };
  const scaleVolume = () => edit((list) => {
    const max = noteBounds(list).peak;
    if (max > 0) for (const n of list) n.v /= max;
  });
  const toggleSlide = () => edit((list) => {
    const on = !list.every((n) => n.sl);
    for (const n of list) { if (on) n.sl = true; else delete n.sl; }
  });

  button.addEventListener('click', () => {
    const count = S.selection.size || notes().length;
    const group = (label, submenu) => ({ label, submenu, disabled: !count });
    showMenuBelow(button, [
      { title: count ? `${S.selection.size ? 'Selected' : 'All'} · ${count} note${count === 1 ? '' : 's'}` : 'No notes' },
      { label: 'Note properties…', shortcut: 'Enter', disabled: S.selection.size !== 1, action: () => properties(S.selection.values().next().value) },
      { label: 'Add note…', shortcut: 'Insert', disabled: !store.selectedChannel, action: () => properties() },
      { label: 'Duplicate', shortcut: 'Ctrl+B', disabled: !count, action: duplicate },
      group('Select', [
        { label: 'Select all', shortcut: 'Ctrl+A', action: () => select(() => true) },
        { label: 'Deselect', shortcut: 'Ctrl+D', action: () => select(() => false) },
        { label: 'Invert selection', action: () => select((n) => !S.selection.has(n)) },
        { label: 'Same pitches', disabled: !S.selection.size, action: () => {
          const pitches = new Set([...S.selection].map((n) => n.p));
          select((n) => pitches.has(n.p));
        } },
        { label: 'Muted notes', action: () => select((n) => n.m) },
        { label: 'Slide notes', action: () => select((n) => n.sl) },
      ]),
      { separator: true },
      group('Timing', [
        { label: 'Quantize…', shortcut: 'Alt+Q', action: quantizeDialog },
        { label: 'Quick quantize', shortcut: 'Ctrl+Q', action: () => quantize() },
        { label: 'Quantize start times', shortcut: 'Shift+Q', action: () => quantize(true) },
        { label: 'Humanize…', action: humanize },
        { separator: true },
        { label: 'Rotate left in each bar', shortcut: 'Ctrl+Shift+←', action: () => rotate(-1) },
        { label: 'Rotate right in each bar', shortcut: 'Ctrl+Shift+→', action: () => rotate(1) },
        { label: 'Flip horizontally', action: () => transform(flipHorizontal) },
      ]),
      group('Pitch', [
        { label: 'Transpose up', shortcut: 'Shift+↑', action: () => transpose(1) },
        { label: 'Transpose down', shortcut: 'Shift+↓', action: () => transpose(-1) },
        { label: 'Octave up', shortcut: 'Ctrl+↑', action: () => transpose(12) },
        { label: 'Octave down', shortcut: 'Ctrl+↓', action: () => transpose(-12) },
        { separator: true },
        { label: 'Flip vertically', action: () => transform(flipVertical) },
        { label: 'Snap to highlighted scale', disabled: !S.scale, action: () => transform((list) => snapToScale(list, S.scale.root, scales[S.scale.name])) },
        { label: 'Limit to range…', shortcut: 'Alt+K', action: limitDialog },
      ]),
      group('Length', [
        { label: 'Quick legato', shortcut: 'Ctrl+L', action: legato },
        { label: 'Glue same-pitch notes', shortcut: 'Ctrl+G', action: join },
        { label: 'Shorten to grid', shortcut: 'Shift+D', action: shorten },
        { separator: true },
        { label: 'Short (25%)', action: () => transform((list) => articulate(list, 0.25)) },
        { label: 'Staccato (50%)', action: () => transform((list) => articulate(list, 0.5)) },
        { label: 'Tenuto (90%)', action: () => transform((list) => articulate(list, 0.9)) },
      ]),
      group('Expression', [
        { label: 'Randomize velocity', shortcut: 'Alt+R', action: randomize },
        { label: 'Scale velocity to 100%', action: scaleVolume },
        { label: 'Fade in', action: () => transform((list) => velocityRamp(list, 0.15, noteBounds(list).peak)) },
        { label: 'Fade out', action: () => transform((list) => velocityRamp(list, noteBounds(list).peak, 0.15)) },
        { label: 'Toggle slide', action: toggleSlide },
        { label: 'Reset pan, fine pitch and modulation', action: () => edit((list) => {
          for (const n of list) { delete n.pan; delete n.fine; delete n.mx; delete n.my; }
        }) },
      ]),
      { separator: true },
      { label: 'Arpeggiate…', shortcut: 'Alt+A', action: arpDialog, disabled: !count },
      { label: 'Strum…', shortcut: 'Alt+S', action: strumDialog, disabled: !count },
      { label: 'Chop…', shortcut: 'Alt+U', action: chopDialog, disabled: !count },
      { label: 'Flam', action: () => transform((list) => flam(list, { offset: Math.min(0.5, size() / 4) })), disabled: !count },
      { separator: true },
      { label: 'Show event lane', checked: events.visible(), shortcut: 'Shift+Enter', action: events.toggle },
      { label: 'Resize from left edge', checked: S.resizeLeft, shortcut: 'Ctrl+Alt+Home', action: () => { S.resizeLeft = !S.resizeLeft; } },
      { label: 'Editable ghost notes', checked: S.editGhosts, shortcut: 'Ctrl+Alt+V', action: () => setGhosts(true, !S.editGhosts) },
    ]);
  });

  const alt = { a: arpDialog, s: strumDialog, u: chopDialog, r: randomize, q: quantizeDialog, k: limitDialog };
  const ctrl = { q: () => quantize(), l: legato, g: join };
  const shift = { q: () => quantize(true), d: shorten };
  function shortcut(e) {
    const command = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const table = e.altKey && !command && !e.shiftKey ? alt
      : !e.altKey && command && !e.shiftKey ? ctrl
        : !e.altKey && !command && e.shiftKey ? shift : null;
    if (table && Object.hasOwn(table, key)) {
      if (!e.repeat) table[key]();
      return true;
    }
    if (command && !e.altKey && e.shiftKey && (key === 'arrowleft' || key === 'arrowright')) {
      rotate(key === 'arrowleft' ? -1 : 1);
      return true;
    }
    return false;
  }
  return { shortcut, transpose };
}
