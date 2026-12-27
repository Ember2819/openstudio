import test from 'node:test';
import assert from 'node:assert/strict';
import { commandIndex, searchCommands } from '../src/commandsearch.js';

const actions = [
  { group: 'Transport', label: 'Play / pause', key: 'Space' },
  { group: 'File', label: 'Export audio (WAV)', key: 'Ctrl+R', terms: 'bounce render' },
  { group: 'Channels', label: 'Bright Piano' },
  { group: 'Windows', label: 'Piano roll', key: 'F7' },
  { group: 'Channels', label: 'Piano' },
  { group: 'Patterns', label: 'Écho 2' },
  { group: 'Channels', label: 'ピアノ' },
];
const find = (s, count) => searchCommands(commandIndex(actions), s, count).map((r) => r.label);

test('command search prioritizes exact labels, then prefixes and whole words', () => {
  assert.deepEqual(find(' piano '), ['Piano', 'Piano roll', 'Bright Piano']);
  assert.deepEqual(find('channel piano'), ['Bright Piano', 'Piano']);
  assert.deepEqual(find('piano', 2), ['Piano', 'Piano roll']);
  assert.deepEqual(find('', 1), ['Play / pause']);
});

test('search accepts aliases, reordered words, shortcuts and Unicode names', () => {
  assert.deepEqual(find('render wav'), ['Export audio (WAV)']);
  assert.deepEqual(find('Ctrl + R'), ['Export audio (WAV)']);
  assert.deepEqual(find('f7'), ['Piano roll']);
  assert.deepEqual(find('2 echo'), ['Écho 2']);
  assert.deepEqual(find('ピアノ'), ['ピアノ']);
  assert.deepEqual(find('not [here]*'), []);
});
