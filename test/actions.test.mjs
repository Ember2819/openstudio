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

test('library-only imports and rack drops each undo the whole batch, including sample bytes', async () => {
  const files = ['take1.wav', 'take2.wav'].map((name) => new File([new Uint8Array(32)], name));
  const app = setup({ openSamples: async () => files });
  const { store } = app;
  const before = store.serialize();
  await app.actions.importSamples();
  assert.equal(store.dirty, true);
  assert.equal(store.samples.size, 2);
  assert.equal(store.project.channels.length, 4);
  assert.ok(store.undo());
  assert.equal(store.serialize(), before);
  await app.actions.dropFiles(files);
  assert.equal(store.project.channels.length, 6);
  assert.equal(store.selectedChannel.name, 'take2');
  assert.equal(store.samples.size, 2);
  assert.ok(store.undo());
  assert.equal(store.serialize(), before);
});

test('a bad drop or a project switch during decoding leaves nothing in the sample bank', async () => {
  const app = setup();
  const { store } = app;
  const files = ['ok.wav', 'bad.wav'].map((name) => new File([new Uint8Array(32)], name));
  let count = 0;
  app.engine.decodeSample = async () => (++count === 1 ? { duration: 1 } : null);
  await app.actions.dropFiles(files);
  assert.match(dialogs.join(), /bad.wav/);
  assert.equal(store.samples.size, 0);
  assert.equal(store.dirty, false);
  app.engine.decodeSample = async () => { store.resetToDefault(); return { duration: 1 }; };
  await app.actions.importSamples(files);
  assert.equal(store.samples.size, 0);
  assert.equal(store.dirty, false);
});

test('playlist drops keep fractional durations and refuse to place clips outside the playlist', async () => {
  const app = setup();
  const { store, actions, transport } = app;
  const files = ['one.wav', 'two.wav'].map((name) => new File([new Uint8Array(32)], name));
  await actions.importSamples(files, { start: 1, track: 124 });
  assert.match(dialogs.join(), /tracks/);
  assert.equal(store.samples.size, 0);
  assert.equal(store.dirty, false);
  const clips = await actions.importSamples(files, { start: 1, track: 123 });
  assert.deepEqual(clips.map((c) => c.track), [123, 124]);
  assert.ok(Math.abs(clips[0].len * transport.stepDur - 2) < 1e-6);
  store.undo();
  assert.equal(store.project.playlist.clips.length, 0);
  assert.equal(store.samples.size, 0);
});
