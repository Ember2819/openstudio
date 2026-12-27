import test from 'node:test';
import assert from 'node:assert/strict';
import { COLORS } from '../src/util.js';
import { THEMES, contrast } from '../src/theme.js';
import { clipColors } from '../src/ui/clipcolors.js';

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
