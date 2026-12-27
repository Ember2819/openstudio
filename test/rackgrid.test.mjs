import test from 'node:test';
import assert from 'node:assert/strict';
import { rackRange, rackOffset, previewGrid } from '../src/ui/rackgrid.js';
import { previewTarget, rackNotes } from '../src/ui/rackpreview.js';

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


test('notes line up with pads on either side of beat gaps and virtualized boundaries', () => {
  for (const group of [3, 4, 6, 8]) for (const first of [0, 32, 64]) for (const extra of [0, 12.5]) {
    const end = first + 64;
    const width = rackOffset(end, group) - rackOffset(first, group) - 3 + extra * (end - first);
    const { x, right, stepAt } = previewGrid({ first, end, group }, width);
    for (let i = first; i < end; i++) {
      const left = rackOffset(i, group) - rackOffset(first, group) + (i && i % group === 0 ? 7 : 0) + extra * (i - first);
      assert.equal(x(i), left);
      assert.equal(right(i + 1), left + 19 + extra);
      assert.ok(Math.abs(stepAt(x(i + 0.275)) - i - 0.275) < 1e-10);
    }
    assert.equal(x(end), width);
    assert.equal(stepAt(-1), first);
  }
});

test('off-grid drum hits stay editable, chords and pitched hits open at the clicked note', () => {
  const note = { p: 51, s: 6.25, l: 1, v: 0.27 };
  const top = { ...note, p: 61, m: true };
  const bass = { ...note, p: 31, s: 2, l: 3 };
  assert.equal(rackNotes([note], 51).melodic, false);
  assert.equal(rackNotes([note, { ...note, s: 6.75 }], 51).melodic, true);
  assert.equal(rackNotes([note]).melodic, true);
  const data = rackNotes([note, top, bass]);
  assert.equal(data.hits.get(6), 28);
  assert.deepEqual(previewTarget(data), { step: 2, pitch: 31 });
  assert.deepEqual(previewTarget(data, 6.5, 0), { step: 6.5, pitch: 61 });
  assert.deepEqual(previewTarget(data, 6.5, 0.4), { step: 6.5, pitch: 51 });
  assert.deepEqual(previewTarget(data, 5.4, 0), { step: 5.4, pitch: 31 });
});
