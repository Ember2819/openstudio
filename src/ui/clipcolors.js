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


// Choose a foreground against the actual grid, then ink against that
// foreground. A channel colour is user supplied, including black or white.
export function noteColors(grid, source, velocity, muted = false, selected = false) {
  const bright = contrast(grid, '#ffffff') > contrast(grid, '#000000');
  const paper = bright ? '#ffffff' : '#000000';
  const ink = bright ? '#101820' : '#ffffff';
  const base = muted ? mix(grid, paper, 0.34) : mix(grid, source, 0.67 + 0.33 * velocity);
  const tint = selected ? 0.48 : muted ? 0 : 0.09 + 0.14 * velocity;
  let body = mix(base, paper, tint);
  const ratio = muted ? 2 : 3;
  for (let i = 1; i <= 10 && contrast(grid, body) < ratio; i++) body = mix(base, paper, i / 10);
  return { body, label: readableInk(body, ink), border: selected ? paper : mix(grid, body, 0.27) };
}
