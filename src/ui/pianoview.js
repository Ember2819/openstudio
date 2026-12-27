import { clamp, MAX_PITCH, ROOT_NOTE } from '../util.js';
import { noteBounds } from '../notetools.js';

export const MIN_PIANO_SCALE = 1 / 1024;
export const MAX_PIANO_SCALE = 192;
const PITCHES = MAX_PITCH + 1;

export function centeredPitch(pitch, row, height) {
  return clamp(Math.round((MAX_PITCH + 0.5 - pitch) * row - height / 2), 0, Math.max(0, PITCHES * row - height));
}

/**
 * Fit the time span and pitch range independently. Opening a long import
 * should still give editable notes instead of a row of subpixel dots.
 */
export function pianoView({ width, height, steps, notes, root = ROOT_NOTE, selection = false, opening = false }) {
  const bounds = noteBounds(notes);
  const hasNotes = bounds.high >= bounds.low;
  const selected = selection && hasNotes;
  const start = selected ? bounds.start : 0;
  const end = selected ? bounds.end : steps;
  const pitch = hasNotes ? (bounds.low + bounds.high) / 2 : root;
  const range = hasNotes ? bounds.high - bounds.low + 1 : 1;
  const scale = clamp((width - (selected ? 48 : 14)) / (end - start), opening ? 6 : MIN_PIANO_SCALE, opening ? 64 : MAX_PIANO_SCALE);
  const row = clamp(Math.floor(height / (range + (selected ? 4 : 6))), opening ? 8 : 3, selected ? 28 : 18);
  let left = selected ? (start + end) * scale / 2 - width / 2 : 0;
  if (opening && hasNotes && bounds.start * scale >= width - 12) left = bounds.start * scale - 24;
  return { scale, row, left: Math.max(0, left), y: centeredPitch(pitch, row, height) };
}

export function zoomPiano(view, factor, rowDelta, x, y) {
  const scale = clamp(view.scale * factor, MIN_PIANO_SCALE, MAX_PIANO_SCALE);
  const row = clamp(view.row + rowDelta, 3, 36);
  return {
    scale, row,
    left: Math.max(0, (view.left + x) * scale / view.scale - x),
    y: Math.max(0, (view.y + y) * row / view.row - y),
  };
}
