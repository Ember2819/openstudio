import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
store.set('openstudio.keymap', JSON.stringify({ save: ['Ctrl+W'], bogus: ['X'], undo: 'not a list' }));
const { keymap, COMMANDS, comboLabel } = await import('../src/keymap.js');

test('saved keys load, unknown or broken entries are dropped', () => {
  assert.deepEqual(keymap.binds('save'), ['Ctrl+W']);
  assert.deepEqual(keymap.binds('undo'), ['Ctrl+Z'], 'a broken entry falls back to the default');
  assert.equal(keymap.map().get('Ctrl+W'), 'save');
  assert.equal(keymap.map().get('Ctrl+S'), undefined);
});

test('rebinding, defaults, conflicts and labels', () => {
  let changes = 0;
  keymap.on('change', () => changes++);
  keymap.set('record', ['Ctrl+Shift+R']);
  assert.equal(keymap.map().get('Ctrl+Shift+R'), 'record', 'a key the user chose wins over a default');
  const c = keymap.conflicts();
  assert.ok(c.get('record|Ctrl+Shift+R').includes('Export stems'));
  assert.ok(c.get('export-stems|Ctrl+Shift+R').includes('Record'));
  keymap.set('record', ['R']);
  assert.equal(keymap.map().get('R'), 'record');
  assert.equal(keymap.conflicts().size, 0);
  keymap.set('save', ['Ctrl+S']);
  assert.ok(keymap.isDefault('save'), 'setting the default keys clears the override');
  assert.equal(JSON.parse(store.get('openstudio.keymap')).save, undefined);
  keymap.reset();
  assert.deepEqual(keymap.binds('record'), []);
  assert.ok(changes >= 4);
  assert.equal(keymap.label('next-pattern'), '=');
  assert.equal(comboLabel('Shift+='), '+');
});

test('every default key is bound to one command only', () => {
  keymap.reset();
  assert.equal(keymap.conflicts().size, 0);
  assert.equal(new Set(COMMANDS.map((c) => c[0])).size, COMMANDS.length);
});

test('tiling bindings preserve the numeric keypad plus and the movable modifier', async () => {
  const { relativeCombo, resolveCombo, comboOf } = await import('../src/ui/tiling.js');
  for (const code of ['NumpadAdd', 'NumpadSubtract', 'KeyT', 'ScrollLock', 'F3']) {
    const combo = comboOf({ code, ctrlKey: true, altKey: true, shiftKey: true });
    const bind = relativeCombo(combo, 'Ctrl+Alt');
    assert.equal(resolveCombo(bind, 'Ctrl+Alt'), combo);
    assert.equal(resolveCombo(bind, 'Super'), combo.replace('Ctrl+Alt+Shift', 'Shift+Super'));
  }
  assert.equal(resolveCombo('Mod+Num+', 'Alt'), 'Alt+Num+');
  assert.equal(relativeCombo('Shift+Num+', 'Alt'), 'Shift+Num+');
});

test('an unavailable settings store keeps keyboard edits live and marks them unsaved', () => {
  const write = localStorage.setItem;
  const changes = [];
  const stop = keymap.on('change', () => changes.push(keymap.unsaved));
  try {
    localStorage.setItem = () => { throw new Error('Quota exceeded'); };
    keymap.set('record', ['F12']);
    assert.equal(keymap.map().get('F12'), 'record');
    assert.equal(keymap.unsaved, true);
  } finally {
    localStorage.setItem = write;
    keymap.reset('record');
    stop();
  }
  assert.deepEqual(changes, [true, false]);
});
