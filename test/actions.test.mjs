// File actions (open, save, drop, demo) against a stand-in for the native side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './agent-fixture.mjs';

/** Every element of the dialogs, flattened: enough DOM for ui/dialog.js. */
const dialogs = [];
class El {
  constructor() { this.nodeType = 1; this.children = []; this.style = {}; this.dataset = {}; this.classList = { add() {}, remove() {}, toggle() {} }; }
  append(...c) { this.children.push(...c); }
  appendChild(c) { this.children.push(c); return c; }
  setAttribute() {}
  addEventListener() {}
  remove() {}
  focus() {}
  contains() { return true; }
  querySelector() { return null; }
}
const textOf = (n) => (n instanceof El ? `${n.textContent ?? ''} ${n.children.map(textOf).join(' ')}` : typeof n === 'string' ? n : n?.text ?? '');
const overlay = new El();
overlay.append = (el) => dialogs.push(textOf(el));
globalThis.document = { createElement: () => new El(), createTextNode: (text) => ({ text }), getElementById: () => overlay, activeElement: null };
globalThis.window = Object.assign(new EventTarget(), {});

function setup(api = {}) {
  dialogs.length = 0;
  globalThis.window.studioAPI = { setTitle() {}, ...api };
  return makeApp();
}

test('a failed save says so and leaves the project unsaved', async () => {
  const app = setup({ saveProject: async () => { throw new Error('/x.osp: No space left on device'); } });
  app.store.addPattern('Verse');
  await app.actions.saveProject(false);
  assert.equal(app.store.dirty, true);
  assert.match(dialogs.join(), /No space left/);
});

test('saving names the project after its file', async () => {
  const app = setup({ saveProject: async () => '/music/Song.osp' });
  app.store.addPattern('Verse');
  await app.actions.saveProject(true);
  assert.deepEqual([app.store.project.name, app.store.filePath, app.store.dirty], ['Song', '/music/Song.osp', false]);
});

test('edits made while a save is running stay unsaved changes', async () => {
  const app = setup({ saveProject: async () => { app.store.addPattern('Late'); return '/music/Song.osp'; } });
  app.store.addPattern('Verse');
  await app.actions.saveProject(true);
  assert.equal(app.store.filePath, '/music/Song.osp');
  assert.equal(app.store.dirty, true);
});

test('a project opened during a save does not take over the saved file', async () => {
  const app = setup({ saveProject: async () => { app.store.resetToDefault(); return '/music/Song.osp'; } });
  await app.actions.saveProject(true);
  assert.equal(app.store.filePath, null);
  assert.equal(app.store.project.name, 'Untitled');
});

test('an opened project carries the name of its file', async () => {
  const app = setup();
  const text = app.store.serialize(); // "Untitled" inside, as a first save writes it
  globalThis.window.studioAPI.openProject = async () => ({ kind: 'osp', path: 'C:\\music\\Song.osp', text });
  await app.actions.openProject();
  assert.equal(app.store.project.name, 'Song');
  assert.equal(app.store.dirty, false);
});

test('a project that cannot be read is reported', async () => {
  const app = setup({ recent: { open: async () => { throw new Error('Permission denied'); } } });
  await app.actions.openProject('/music/a.osp');
  assert.match(dialogs.join(), /Permission denied/);
});

test('a dropped .osp opens, without a file to save over', async () => {
  const app = setup();
  app.store.addPattern('From the file');
  const text = app.store.serialize();
  app.store.resetToDefault();
  app.store.filePath = '/music/other.osp';
  await app.actions.dropFiles([new File([text], 'Dropped.osp')]);
  assert.equal(app.store.project.patterns.at(-1).name, 'From the file');
  assert.equal(app.store.project.name, 'Dropped');
  assert.equal(app.store.filePath, null);
});

test('saving the demo does not overwrite the project that was open', () => {
  const app = setup();
  app.store.filePath = '/music/mine.osp';
  app.actions.loadDemo();
  assert.equal(app.store.filePath, null);
  assert.equal(app.store.project.name, 'Demo beat');
});

test('a project picked while the current project changes does not overwrite the edit', async () => {
  const app = setup();
  const text = app.store.serialize();
  globalThis.window.studioAPI.openProject = async () => {
    app.store.addPattern('New work');
    return { kind: 'osp', path: '/music/other.osp', text };
  };
  await app.actions.openProject();
  assert.equal(app.store.currentPattern.name, 'New work');
  assert.equal(app.store.dirty, true);
  assert.match(dialogs.join(), /changed/);
});

test('a cancelled or overlapping save never gives permission to close the window', async () => {
  let finish;
  const app = setup({ saveProject: () => new Promise((resolve) => { finish = resolve; }) });
  app.store.addPattern('Work');
  const first = app.actions.saveProject();
  assert.equal(await app.actions.saveProject(), false);
  assert.match(dialogs.join(), /already in progress/);
  finish(null);
  assert.equal(await first, false);
  assert.equal(app.store.dirty, true);
  globalThis.window.studioAPI.saveProject = async () => '/music/Work.osp';
  assert.equal(await app.actions.saveProject(), true);
});

test('a change of selection during a save leaves the file clean', async () => {
  const app = setup({ saveProject: async () => {
    app.store.selectChannel(app.store.project.channels[2].id);
    return '/music/Work.osp';
  } });
  app.store.addPattern('Work');
  assert.equal(await app.actions.saveProject(), true);
  assert.equal(app.store.dirty, false);
});
