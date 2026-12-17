import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceRects } from '../src/ui/workspace.js';

test('rack and arrangement fit together from minimum window size to ultrawide', () => {
  for (const [w, h] of [[960 - 235, 600 - 86], [1100, 650], [2000, 990]]) {
    for (const n of [0, 4, 7, 48]) {
      const { rack, playlist } = workspaceRects(w, h, n, true, true);
      assert.ok(rack.h >= 140 && playlist.h >= 260);
      assert.ok(rack.y + rack.h < playlist.y);
      assert.ok(playlist.y + playlist.h <= h);
      assert.equal(rack.w, playlist.w);
      assert.ok(playlist.x + playlist.w <= w);
    }
  }
});

test('panels reclaim the space when the other is hidden or collapsed', () => {
  const full = workspaceRects(1000, 750, 4, false, true).playlist;
  const rack = workspaceRects(1000, 750, 4, true, false).rack;
  assert.deepEqual(full, rack);
  const collapsed = workspaceRects(1000, 750, 4, true, true, true);
  assert.ok(collapsed.playlist.h > 690 && collapsed.playlist.y >= collapsed.rack.h);
});
