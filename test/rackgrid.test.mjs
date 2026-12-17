import test from 'node:test';
import assert from 'node:assert/strict';
import { rackRange, rackOffset } from '../src/ui/rackgrid.js';

test('short patterns use every column, including when the rack is narrow', () => {
  assert.deepEqual(rackRange(16, 4, 80, 300), { first: 0, end: 16 });
  assert.equal(rackOffset(4, 4), 88);
  assert.equal(rackOffset(5, 4), 117);
});

test('the rendered slice covers the viewport at every beat grouping and at the end', () => {
  const count = 10001;
  for (const group of [4, 6, 8, 16]) {
    for (const width of [0, 700, 1440, 3500]) {
      const total = rackOffset(count, group);
      for (let left = 0; left <= total; left += 359) {
        const { first, end } = rackRange(count, group, left, width);
        assert.ok(first >= 0 && end <= count && end > first);
        assert.ok(rackOffset(first, group) <= left);
        assert.ok(rackOffset(end, group) >= Math.min(total, left + width));
        assert.ok(end - first <= Math.ceil(width / 22) + 128);
      }
      assert.equal(rackRange(count, group, total - width, width).end, count);
    }
  }
});
