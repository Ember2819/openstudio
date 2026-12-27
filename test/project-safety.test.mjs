import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { Store } from '../src/state.js';
import { createLeaveGuard } from '../src/projectio.js';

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

test('a cancelled save, a stale discard or a declined close never closes the window', async () => {
  const app = makeApp();
  app.store.addPattern('Work');
  const notices = [];
  for (const choice of [null, 'save', 'discard']) {
    app.actions.saveProject = async () => false;
    const guard = createLeaveGuard(app, async () => {
      if (choice === 'discard') app.store.addPattern('More work');
      return choice;
    }, (title) => notices.push(title));
    await guard.exit(() => assert.fail('closed with unsaved changes'));
    assert.ok(app.store.dirty);
  }
  assert.deepEqual(notices, ['Project changed']);
});

test('saving before quitting finishes the last take and clears recovery data before exit', async () => {
  const app = makeApp();
  const actions = [];
  app.transport.recording = app.transport.playing = true;
  app.recorder = {
    capturing: true,
    async whenFinished() {
      assert.equal(app.transport.playing, false);
      app.store.addPattern('Take');
      this.capturing = false;
      actions.push('finish');
    },
  };
  app.autosave = { async whenCleared() { await Promise.resolve(); actions.push('clear'); } };
  app.actions.saveProject = async () => {
    assert.equal(app.store.currentPattern.name, 'Take');
    actions.push('save');
    app.store.dirty = false;
    return true;
  };
  const guard = createLeaveGuard(app, (_name, _reason, recording) => {
    assert.equal(recording, true);
    return 'save';
  }, assert.fail);
  await Promise.all([guard.exit(() => actions.push('close')), guard.exit(() => actions.push('close again'))]);
  assert.deepEqual(actions, ['finish', 'save', 'clear', 'close']);
});

test('a save immediately after Stop waits for the recorded audio to arrive', async () => {
  const app = makeApp();
  app.recorder = {
    capturing: true,
    async whenFinished() {
      app.store.addSample('Last take.wav', new ArrayBuffer(32));
      this.capturing = false;
    },
  };
  const { path } = await call(app, 'save_project', { path: '/music/final.osp' });
  const disk = JSON.parse(new TextDecoder().decode(app.written.get(path)));
  assert.equal(Object.values(disk.samples)[0].name, 'Last take.wav');
});

test('a recording in progress blocks project replacement through MCP', async () => {
  const app = makeApp();
  app.recorder = { capturing: true };
  assert.match(await callFails(app, 'new_project', { force: true }), /recording/i);
  assert.match(await callFails(app, 'open_project', { path: '/x.osp', force: true }), /recording/i);
});

test('edits arriving as the autosave is cleared keep the window open', async () => {
  const app = makeApp();
  app.store.addPattern('Old work');
  let flushed = false;
  app.autosave = {
    async discard() { app.store.addPattern('Keep me'); },
    flush() { flushed = true; },
  };
  await createLeaveGuard(app, () => 'discard', assert.fail).exit(() => assert.fail('closed with newer work'));
  assert.ok(flushed);
  assert.equal(app.store.currentPattern.name, 'Keep me');
  assert.ok(app.store.dirty);
});

test('a pending save detects a replaced sample even when the project JSON stays the same', async () => {
  const app = makeApp();
  const id = app.store.addSample('take.wav', new ArrayBuffer(32));
  app.store.dirty = true;
  app.files.write = async (path) => {
    app.store.samples.set(id, { name: 'take.wav', data: new ArrayBuffer(64), buffer: null });
    return path;
  };
  await call(app, 'save_project', { path: '/projects/take.osp' });
  assert.equal(app.store.dirty, true);
  assert.equal(app.store.samples.get(id).data.byteLength, 64);
});
