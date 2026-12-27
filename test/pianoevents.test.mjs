import test from 'node:test';
import assert from 'node:assert/strict';
import { pickEvent, relativeEvents, eventBrush, eventRamp } from '../src/pianoevents.js';

test('overlapping stems resolve by velocity and selection rather than note order', () => {
  const a = { s: 4, v: 0.15 }, b = { s: 4, v: 0.75 }, c = { s: 4, v: 0.75 };
  const selection = new Set([c]);
  const hit = (step, value) => pickEvent([a, b, c], selection, 'v', { step, value }, 32, 80);
  assert.equal(hit(4.05, 0.12), a);
  assert.equal(hit(4.01, 0.77), c);
  assert.equal(hit(7, 0.4), null);
});

test('velocity drags recover differences after saturation and only checkpoint once', () => {
  let checkpoints = 0;
  const notes = [{ v: 0.9 }, { v: 0.45 }];
  const adjust = relativeEvents(notes, 'v', () => checkpoints++);
  assert.equal(adjust(0), false);
  assert.equal(checkpoints, 0);
  adjust(0.6);
  assert.deepEqual(notes.map((n) => n.v), [1, 1]);
  adjust(-0.1);
  assert.deepEqual(notes.map((n) => n.v), [0.8, 0.35]);
  assert.equal(checkpoints, 1);
});

test('a fast brush fills crossed handles and sticks to the grabbed chord voice', () => {
  const a = { s: 2, v: 0.15 }, b = { s: 2, v: 0.75 }, c = { s: 3.5, v: 1 }, d = { s: 5, v: 1 };
  const move = eventBrush([a, b, c, d], 'v', () => {});
  move(a, { step: 2, value: 0.2 });
  assert.equal(move(b, { step: 2, value: 0.8 }).note, a);
  move(d, { step: 5, value: 0.1 });
  assert.deepEqual([a.v, b.v, c.v, d.v], [0.8, 0.75, 0.45, 0.1]);
});

test('event ramps interpolate fractional starts and restore optional properties on reversal', () => {
  const notes = [{ s: 0.25 }, { s: 0.5 }, { s: 0.75 }];
  const paint = eventRamp(notes, 'fine', () => {});
  paint({ step: 0.25, value: -100 });
  paint({ step: 0.75, value: 60 });
  assert.deepEqual(notes.map((n) => n.fine), [-100, -20, 60]);
  paint({ step: 0.5, value: 0 });
  assert.deepEqual(notes, [{ s: 0.25, fine: -100 }, { s: 0.5 }, { s: 0.75 }]);
});


test('nudging a group preserves sub-percent differences from MIDI imports', () => {
  const notes = [{ v: 0.7874 }, { v: 0.7851 }];
  const adjust = relativeEvents(notes, 'v', () => {});
  adjust(0.05);
  assert.deepEqual(notes.map((n) => n.v), [0.8374, 0.8351]);
});
