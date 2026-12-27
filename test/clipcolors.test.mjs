import test from 'node:test';
import assert from 'node:assert/strict';
import { COLORS } from '../src/util.js';
import { THEMES, contrast } from '../src/theme.js';
import { clipColors, noteColors } from '../src/ui/clipcolors.js';

test('clip titles and event previews remain legible across themes and arbitrary source colors', () => {
  const colors = [...COLORS, '#000000', '#ffffff', '#808080', '#cc0011', '#ffff11', '#1100ff', '#00cc00'];
  for (const { grid } of Object.values(THEMES)) for (const source of colors) for (const muted of [false, true]) {
    const p = clipColors(grid, source, muted);
    assert.ok(contrast(p.label, p.bar) >= 4.5, source);
    assert.ok(contrast(p.note, p.body) >= 3, source);
    assert.ok(contrast(p.border, p.body) >= 1.5, source);
    assert.ok(contrast(p.selected, p.bar) >= 4.5, source);
  }
});


test('piano notes, selection and mute keep readable ink for custom colors and quiet hits', () => {
  for (const { grid } of Object.values(THEMES)) for (const source of [...COLORS, '#000000', '#ffffff', '#808080', '#ffde00']) {
    for (const muted of [false, true]) for (const selected of [false, true]) for (const v of [0, 0.05, 0.7, 1]) {
      const p = noteColors(grid, source, v, muted, selected);
      assert.ok(contrast(p.label, p.body) >= 4.5, source);
      assert.ok(contrast(grid, p.body) >= (muted ? 2 : 3));
      if (selected) assert.ok(contrast(grid, p.border) >= 3);
    }
  }
});
