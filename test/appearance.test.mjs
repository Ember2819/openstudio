import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_APPEARANCE, THEMES, deriveTokens, restoreAppearance } from '../src/theme.js';
import { restoreTiling } from '../src/ui/tiling.js';

test('the appearance of a new profile and every factory theme round trip', () => {
  assert.deepEqual(restoreAppearance(null), DEFAULT_APPEARANCE);
  for (const [theme, base] of Object.entries(THEMES)) {
    const saved = { ...DEFAULT_APPEARANCE, theme, base };
    assert.deepEqual(restoreAppearance(saved), saved);
  }
});

test('a broken color falls back to its preset without discarding usable settings', () => {
  const state = restoreAppearance({ theme: 'paper', base: { surface: null, accent: 123, grid: '#abc', bg: '#18354e' },
    wallpaper: { kind: 'custom', blur: 'bad', dim: 0.65, fit: 'tile', autoTheme: true } });
  assert.equal(state.base.surface, THEMES.paper.surface);
  assert.equal(state.base.accent, THEMES.paper.accent);
  assert.equal(state.base.grid, '#aabbcc');
  assert.equal(state.base.bg, '#18354e');
  assert.deepEqual(state.wallpaper, { kind: 'custom', value: null, fit: 'tile', blur: 0, dim: 0.65, autoTheme: true });
  assert.doesNotThrow(() => deriveTokens(state.base));
  assert.deepEqual(restoreAppearance({ base: [], theme: {}, wallpaper: { kind: 'gradient', value: {} } }), DEFAULT_APPEARANCE);
});

test('layout recovery drops unreadable entries and keeps each visible editor once', () => {
  const saved = {
    cfg: { mode: 'tiling', mod: 'Ctrl+Alt', gaps: 'auto', orient: { playlist: 'big', mixer: 'wide' },
      binds: { 'toggle-tiling': [null], 'focus-window-up': ['Mod+U'], 'focus-window-down': [] } },
    columns: [null, { ids: 'rack' }, { ids: ['playlist', 'playlist', null], active: 'other', width: { frac: 'half' } },
      { ids: ['playlist', 'mixer', 'rack'], active: 'rack', heights: { mixer: -120, rack: 192 }, width: { frac: 1 }, prevWidth: { frac: 0.65 } }],
    manual: true, focus: 'rack',
  };
  const layout = restoreTiling(saved);
  assert.deepEqual(layout.columns.map((c) => c.ids), [['playlist'], ['mixer', 'rack']]);
  assert.equal(layout.columns[0].active, 'playlist');
  assert.equal(layout.columns[0].width, null);
  assert.equal(layout.columns[1].active, 'rack');
  assert.equal(layout.columns[1].prevWidth.frac, 0.65);
  assert.deepEqual(layout.columns[1].heights, { rack: 192 });
  assert.deepEqual(layout.cfg.orient, { mixer: 'wide' });
  assert.deepEqual(layout.cfg.binds['toggle-tiling'], ['Mod+T']);
  assert.deepEqual(layout.cfg.binds['focus-window-up'], ['Mod+U']);
  assert.deepEqual(layout.cfg.binds['focus-window-down'], []);
  assert.equal(layout.cfg.mod, 'Ctrl+Alt');
  assert.equal(layout.focus, 'rack');
  assert.deepEqual(restoreTiling(layout), layout);
  assert.deepEqual(restoreTiling({ cfg: { orient: null }, columns: {} }), restoreTiling(null));
});
