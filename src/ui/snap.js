// Shared snap logic for the playlist and piano roll. Sizes are in steps (1/16 notes).
export const SNAPS = [
  { id: 'line', label: 'Line' },
  { id: 'none', label: 'None' },
  { id: 'sixth-step', label: '1/6 step', size: 1 / 6 },
  { id: 'quarter-step', label: '1/4 step', size: 0.25 },
  { id: 'third-step', label: '1/3 step', size: 1 / 3 },
  { id: 'half-step', label: '1/2 step', size: 0.5 },
  { id: 'step', label: 'Step', size: 1 },
  { id: 'sixth-beat', label: '1/6 beat', beats: 1 / 6 },
  { id: 'quarter-beat', label: '1/4 beat', beats: 1 / 4 },
  { id: 'third-beat', label: '1/3 beat', beats: 1 / 3 },
  { id: 'half-beat', label: '1/2 beat', beats: 1 / 2 },
  { id: 'beat', label: 'Beat', beats: 1 },
  { id: 'bar', label: 'Bar' },
];

/**
 * Resolve the effective snap size in steps for the given zoom (pixels per step). 0 = no snapping.
 * `beat` / `bar` are the project's beat and bar lengths in steps (time signature), 4 and 16 in 4/4.
 */
export function snapSize(id, pxPerStep, beat = 4, bar = 16) {
  if (id === 'none') return 0;
  if (id === 'bar') return bar;
  const snap = SNAPS.find((s) => s.id === id);
  if (snap?.size) return snap.size;
  if (snap?.beats) return snap.beats * beat;
  // "Line": snap to the finest grid line that is visible at this zoom level
  for (const size of [0.25, 0.5, 1, beat / 2, beat, bar]) if (size * pxPerStep >= 10) return size;
  return bar;
}

export const snapRound = (v, size) => (size ? Math.round(v / size) * size : v);
export const snapFloor = (v, size) => (size ? Math.floor(v / size + 1e-9) * size : v);


/**
 * Draw only lines that can be distinguished. Multiplying an integer index
 * by the division avoids cumulative drift for thirds in long arrangements.
 * All supported snap values divide either a beat or a bar exactly.
 */
export function gridSpacing(scale, beat, bar, snap) {
  const barMultiple = (min) => 2 ** Math.max(0, Math.ceil(Math.log2(min / (bar * scale))));
  const barLine = bar * barMultiple(6);
  const major = bar * barMultiple(40);
  let interval = barLine;
  if (beat * scale >= 10) {
    const sub = snap || snapSize('line', scale, beat, bar);
    interval = sub < beat && sub * scale >= 6 ? sub : beat;
  }
  return { interval, major, barLine };
}

export function timeGrid(left, width, scale, beat, bar, snap) {
  const { interval, major, barLine } = gridSpacing(scale, beat, bar, snap);
  const perBeat = Math.max(1, Math.round(beat / interval));
  const perBar = Math.max(1, Math.round(barLine / interval));
  const perLabel = Math.max(1, Math.round(major / interval));
  const first = Math.floor(left / (scale * interval));
  const last = Math.ceil((left + width) / (scale * interval));
  const lines = [];
  for (let i = first; i <= last; i++) {
    const step = i * interval;
    const level = i % perBar === 0 ? 'bar' : i % perBeat === 0 ? 'beat' : Number.isInteger(step) ? 'step' : 'sub';
    lines.push({ step, x: Math.round(step * scale - left) + 0.5, level, label: i % perLabel === 0 });
  }
  return { lines, barLine };
}
