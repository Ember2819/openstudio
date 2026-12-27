import { contrast, luminance, mix } from '../theme.js';

// Project colours can be anything from white through black. Prefer a tint
// from the clip itself, then choose the more legible endpoint if necessary.
export function readableInk(background, preferred, ratio = 4.5) {
  if (contrast(background, preferred) >= ratio) return preferred;
  return contrast(background, '#ffffff') > contrast(background, '#000000') ? '#ffffff' : '#000000';
}

export function clipColors(grid, source, muted) {
  const dark = luminance(grid) < 0.3;
  const paper = dark ? '#ffffff' : '#000000';
  const base = mix(grid, dark ? '#06090e' : '#ffffff', 0.18);
  const body = mix(base, source, muted ? 0.19 : 0.29);
  const bar = mix(body, source, muted ? 0.26 : 0.37);
  return {
    body, bar,
    border: readableInk(body, mix(source, paper, muted ? 0.1 : 0.22), 1.5),
    label: readableInk(bar, mix(source, paper, 0.91)),
    note: readableInk(body, mix(source, paper, muted ? 0.32 : 0.52), 3),
    selected: readableInk(bar, paper),
  };
}
