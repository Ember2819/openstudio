import test from 'node:test';
import assert from 'node:assert/strict';
import { curvePath } from '../src/ui/curvepath.js';
import { splitCurve } from '../src/automationcurve.js';
import { MAX_STEP } from '../src/timeline.js';

function trace(points, start = 0, end = 16, width = 320) {
  const pixels = [];
  const record = (x, y) => pixels.push([x, y]);
  curvePath({ moveTo: record, lineTo: record }, points, start, end, 0, width, 0, 100);
  return pixels;
}

test('automation motion has vertical edges at holds, stacked points and waves across a trim', () => {
  const pts = [{ x: 0, y: 0.5, curve: 'hold' }, { x: 2.125, y: 1 }, { x: 2.125, y: 0 }, { x: 5, y: 1 }];
  const path = trace(pts);
  assert.deepEqual(path.slice(0, 4), [[0, 50], [42.5, 50], [42.5, 0], [42.5, 100]]);
  assert.deepEqual(path.at(-1), [320, 0]);
  const pulse = [{ x: 0, y: 0, curve: 'pulse', cycles: 3 }, { x: 10, y: 1 }];
  splitCurve(pulse, 3);
  const trimmed = trace(pulse, 3.25, 7.25);
  assert.deepEqual(trimmed.slice(0, 5), [[0, 0], [60, 0], [60, 100], [220, 100], [220, 0]]);
});

test('canvas only traces the visible run and caps path size for many stacked points', () => {
  const pts = Array.from({ length: 20000 }, (_, i) => ({ x: i / 4000, y: i % 2, curve: 'wave', cycles: 32 }));
  assert.ok(trace(pts, 0, MAX_STEP).length <= 322);
  assert.ok(trace(pts, 100, 101).length <= 2);
  const zoom = trace(pts, 4, 4.0005);
  assert.ok(zoom.length > 155 && zoom.length < 500);
  assert.ok(zoom.every(([x, y]) => x >= 0 && x <= 320.0001 && y >= 0 && y <= 100));
});
