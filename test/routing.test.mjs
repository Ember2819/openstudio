import test from 'node:test';
import assert from 'node:assert/strict';
import { blankProject } from '../src/state.js';
import { feedbackSources, feedbackDestinations, mixerRouting } from '../src/audio/routing.js';

const key = (source) => ({ type: 'sidechain', on: true, params: { source } });

test('key routing avoids self, indirect and reciprocal feedback, including when another effect is bypassed', () => {
  const { mixer: m } = blankProject();
  m[1].fx[0] = key(1);
  m[1].fx[1] = key(2);
  m[2].fx[0] = key(1);
  m[3].sends[4] = 0.8;
  m[4].sends[5] = 0.8;
  m[3].fx[0] = key(5);
  assert.deepEqual([...mixerRouting(m).keys], [['1:1', 2]]);
  m[1].fx[1].on = false;
  delete m[4].sends[5];
  assert.deepEqual([...mixerRouting(m).keys], [['2:0', 1], ['3:0', 5]]);
});

test('solo follows nested upstream sends, return effects and keys without enabling parallel dry output', () => {
  const { mixer: m } = blankProject();
  m[1].sends[2] = 0.8;
  m[2].sends[3] = 0.8;
  m[3].sends[4] = 0.8;
  m[5].sends[4] = 0.8;
  m[4].fx[0] = key(6);
  m[6].fx[0] = key(7);
  m[0].fx[0] = key(8);
  assert.equal(mixerRouting(m).solo, null);
  m[2].solo = m[9].solo = true;
  const { inputs, outputs } = mixerRouting(m).solo;
  assert.deepEqual(inputs, new Set([1, 2, 6, 7, 8, 9]));
  assert.deepEqual(outputs, new Set([2, 3, 4, 9]));
});

test('the add-send picker excludes every route back through sends and live keys', () => {
  const { mixer } = blankProject();
  mixer[405].sends[4] = 0.5;
  mixer[400].sends[4] = 0.9;
  mixer[500].fx[4] = key(4);
  mixer[175].sends[500] = 0.6;
  mixer[500].sends[2] = 0.7;
  const { keys } = mixerRouting(mixer);
  const blocked = feedbackDestinations(mixer, 500, keys);
  assert.deepEqual(blocked, new Set([500, 175, 4, 405, 400]));
  for (let i = 1; i <= 500; i++) {
    assert.equal(blocked.has(i), feedbackSources(mixer, i, keys).has(500));
  }
  mixer[500].bypass = true;
  assert.deepEqual(feedbackDestinations(mixer, 500), new Set([500, 175]));
});
