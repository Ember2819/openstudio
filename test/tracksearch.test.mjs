import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/state.js';
import { trackIndex, matchTracks, trackLabel } from '../src/tracksearch.js';

test('used inserts come first, exact numbers beat prefixes and empty inserts stay reachable', () => {
  const store = new Store();
  store.project.mixer[500].name = 'Reverb';
  const rows = trackIndex(store);
  assert.equal(rows.length, 501);
  assert.deepEqual(rows.slice(0, 7).map((r) => r.i), [0, 1, 2, 3, 4, 500, 5]);
  for (let i = 0; i <= 500; i++) assert.equal(matchTracks(rows, String(i))[0].i, i);
  for (const q of ['#500', 'FX500', 'track 500', 'Insert 0500']) assert.equal(matchTracks(rows, q)[0].name, 'Reverb');
  assert.deepEqual(matchTracks(rows, '501'), []);
  assert.equal(trackLabel(500, 'Insert 500'), 'Insert 500');
  assert.equal(trackLabel(7, 'Insert 2'), '7 · Insert 2');
});

test('find tracks by sources, effects and labels without returning blocked destinations', () => {
  const store = new Store(), p = store.project;
  p.playlist.tracks[499].mixer = 498;
  p.playlist.tracks[499].name = 'Café room';
  p.mixer[498].name = 'Space';
  p.channels[1].name = '808 Clap';
  p.mixer[498].fx[0] = { type: 'reverb' };
  p.mixer[499].name = 'Space';
  p.mixer[498].sends[500] = 0.8;
  const rows = trackIndex(store, { include: (i) => i > 0 && i !== 499, monitor: 497 });
  assert.deepEqual(matchTracks(rows, 'kick').map((r) => r.i), [1]);
  assert.equal(matchTracks(rows, 'kick')[0].name, 'Kick');
  assert.equal(matchTracks(rows, '808')[0].i, 2);
  assert.equal(matchTracks(rows, 'room cafe reverb')[0].i, 498);
  assert.equal(matchTracks(rows, 'live')[0].i, 497);
  assert.equal(matchTracks(rows, 'space')[1].i, 500);
  assert.deepEqual(matchTracks(rows, '499'), []);
  assert.deepEqual(matchTracks(rows, '0'), []);
  assert.equal(trackIndex(store, { follow: 'Kit' })[0].i, null);
});
