import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { Store } from '../src/state.js';

test('an unreadable project never replaces the live project, history, path or samples', () => {
  const s = new Store();
  s.filePath = '/projects/mine.osp';
  const sample = s.addSample('take.wav', new ArrayBuffer(32));
  s.addPattern('Only copy');
  const { project, session } = s;
  const before = s.serialize();
  const audio = s.samples.get(sample);
  for (const bad of [
    { channels: [null], patterns: [] },
    { channels: [], patterns: [{ notes: { 1: 'bad data' } }] },
    { channels: [], patterns: [null] },
    { channels: [], patterns: [], automations: [null] },
  ]) {
    assert.throws(() => s.load(JSON.stringify(bad), '/projects/broken.osp'));
    assert.equal(s.project, project);
    assert.equal(s.serialize(), before);
    assert.equal(s.session, session);
    assert.equal(s.filePath, '/projects/mine.osp');
    assert.equal(s.dirty, true);
    assert.equal(s.samples.get(sample), audio);
  }
  assert.ok(s.undo());
  assert.equal(s.project.patterns.length, 1);
});

test('an MCP save writes a single snapshot and keeps edits made during the write dirty', async () => {
  const app = makeApp();
  const { store } = app;
  store.addPattern('Saved');
  const file = '/projects/first.osp';
  let saved = 0;
  store.on('project-saved', () => saved++);
  const write = app.files.write;
  app.files.write = async (path, data) => {
    assert.equal(store.project.name, 'Untitled');
    store.addPattern('Later');
    return write(path, data);
  };
  const result = await call(app, 'save_project', { path: file });
  const disk = JSON.parse(new TextDecoder().decode(app.written.get(file)));
  assert.equal(result.path, file);
  assert.equal(disk.name, 'first');
  assert.equal(disk.patterns.at(-1).name, 'Saved');
  assert.equal(store.currentPattern.name, 'Later');
  assert.equal(store.filePath, file);
  assert.equal(store.dirty, true);
  assert.equal(saved, 0);
  assert.match(await callFails(app, 'new_project'), /unsaved changes/);
});

test('late MCP saves never change the active project after switching sessions', async () => {
  const app = makeApp();
  const { store } = app;
  app.files.write = async (path) => {
    store.resetToDefault();
    store.addPattern('In another project');
    return path;
  };
  await call(app, 'save_project', { path: '/projects/previous.osp' });
  assert.equal(store.filePath, null);
  assert.equal(store.dirty, true);
  assert.equal(store.project.name, 'Untitled');
});

test('a pending MCP open cannot discard newer edits, even when the old project was approved for discard', async () => {
  for (const force of [true, false]) {
    const app = makeApp();
    const { store } = app;
    if (force) store.addPattern('First edit');
    app.files.read = async () => {
      store.addPattern('Newest edit');
      return new TextEncoder().encode(new Store().serialize());
    };
    assert.match(await callFails(app, 'open_project', { path: '/projects/other.osp', force }), /changed/i);
    assert.equal(store.currentPattern.name, 'Newest edit');
    assert.equal(store.dirty, true);
  }
});
