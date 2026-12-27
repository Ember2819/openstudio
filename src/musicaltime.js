import { MAX_STEP } from './timeline.js';

/** One-based bar and step. Steps can be fractional, including the last step of a bar. */
export function formatPosition(step, bar) {
  const pos = Math.round(step * 1e6) / 1e6;
  return (Math.floor(pos / bar) + 1) + ':' + (1 + pos % bar).toFixed(6).replace(/\.?0+$/, '');
}

export function readPosition(text, bar) {
  const parts = /^(\d+)(?::(\d+(?:\.\d+)?))?$/.exec(text.trim());
  if (!parts) return NaN;
  const measure = Number(parts[1]), step = Number(parts[2] ?? 1);
  const pos = (measure - 1) * bar + (step - 1);
  return measure >= 1 && step >= 1 && step < bar + 1 && pos <= MAX_STEP ? pos : NaN;
}

export function formatDuration(seconds) {
  const cs = Math.round(seconds * 100);
  const minutes = Math.floor(cs / 6000);
  const rest = ((cs % 6000) / 100).toFixed(2).padStart(5, '0');
  return minutes + ':' + rest;
}

/** Snap longer arrangements more coarsely so a handle can land on a bar at any zoom. */
export function overviewStep(position, span, width, beat, bar, fine = false) {
  if (position >= 1) return span;
  const px = width / span;
  const unit = fine ? 1 : px >= 5 ? 1 : px * beat >= 5 ? beat : bar;
  return Math.max(0, Math.min(span, Math.round(position * span / unit) * unit));
}
