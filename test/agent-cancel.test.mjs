import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './agent-fixture.mjs';
import { installAgent } from '../src/agent/index.js';
import { buildMidi } from '../src/midifile.js';

let page;
let replies;
let read;
let changeAccess;
const invoke = async (cmd, args) => {
  switch (cmd) {
    case 'agent_info': return { url: 'http://127.0.0.1:6736/mcp', port: 6736, access: 'edit' };
    case 'agent_set_access': return changeAccess(args.access);
    case 'agent_register': page = args.onCall; break;
    case 'agent_read_file': return read(args);
    case 'agent_result': replies.push(args); break;
    case 'window_title': break;
    default: throw new Error('Unexpected API call ' + cmd);
  }
};
globalThis.window = Object.assign(new EventTarget(), { __TAURI__: { core: { invoke, Channel: class {} } } });
await import('../src/native.js');

const send = (id, name, args = {}, access = 'edit') => page.onmessage({ id, name, args, access, type: 'run' });
const cancel = (id) => page.onmessage({ id, type: 'cancel' });

async function pendingImport() {
  const app = makeApp();
  replies = [];
  await installAgent(app);
  let unblock, begin;
  const started = new Promise((resolve) => { begin = resolve; });
  const data = app.store.renderCopy();
  data.toggleStep(data.currentPattern, data.selectedChannel.id, 0, true);
  const file = buildMidi(data, { song: false });
  read = () => new Promise((resolve) => { unblock = () => resolve(file); begin(); });
  const job = send(1, 'import_midi', { path: '/file.mid' });
  await started;
  return { app, job, unblock };
}

test('a cancelled in-progress import and queued edits cannot change the session or send stale replies', async () => {
  const { app, job, unblock } = await pendingImport();
  const before = app.store.snapshot();
  const queued = send(2, 'set_project', { name: 'Should not arrive' });
  const after = send(3, 'get_project');
  await cancel(1);
  await cancel(2);
  unblock();
  await Promise.all([job, queued, after]);
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.store.undoStack.length, 0);
  assert.deepEqual(replies.map((r) => r.id), [3]);
  assert.equal(replies[0].result.ok, true);
});

test('an edit queued for a previous project fails even if the new project has the same channel IDs', async () => {
  const { app, job, unblock } = await pendingImport();
  const queued = send(2, 'set_project', { bpm: 95 });
  app.store.resetToDefault();
  const before = app.store.snapshot();
  unblock();
  await Promise.all([job, queued]);
  assert.equal(app.store.snapshot(), before);
  assert.deepEqual(replies.map((r) => [r.id, r.result.ok]), [[1, false], [2, false]]);
  assert.match(replies[1].result.error, /queued/);
  await send(3, 'set_project', { bpm: 104 });
  assert.equal(app.store.project.bpm, 104);
});

test('changing MCP access stops an active operation and every queued edit before the first native cancellation arrives', async () => {
  const { app, job, unblock } = await pendingImport();
  const before = app.store.snapshot();
  const queued = send(2, 'set_project', { bpm: 175.5 });
  const another = send(3, 'set_project', { name: 'Old client' });
  let confirm;
  changeAccess = () => new Promise((resolve) => { confirm = resolve; });
  const updating = app.agent.setAccess('paused');
  const late = send(4, 'set_project', { bpm: 95 });
  // Native cancellation events are separate IPC messages. The first can
  // release the page queue before the other messages have been delivered.
  await cancel(1);
  unblock();
  await Promise.all([job, queued, another, late]);
  confirm(null);
  await updating;
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.store.undoStack.length, 0);
  assert.ok(replies.every((r) => !r.result.ok));
  changeAccess = async () => null;
  await app.agent.setAccess('inspect');
  await send(5, 'set_project', { name: 'Delayed edit' });
  assert.equal(app.store.snapshot(), before);
  await send(6, 'get_project', {}, 'inspect');
  assert.equal(replies.at(-1).result.ok, true);
  await app.agent.setAccess('edit');
  await send(7, 'set_project', { bpm: 89 });
  assert.equal(app.store.project.bpm, 89);
});

test('local cancellation stops an import even if saving the access setting fails', async () => {
  const { app, job, unblock } = await pendingImport();
  const before = app.store.snapshot();
  changeAccess = async () => { throw new Error('Unavailable'); };
  await app.agent.setAccess('inspect');
  unblock();
  await job;
  assert.equal(app.store.snapshot(), before);
  assert.equal(app.store.undoStack.length, 0);
  assert.equal(app.agent.access, 'edit');
  assert.deepEqual(replies.map((r) => [r.id, r.result.ok]), [[1, false]]);
  await send(2, 'get_project');
  assert.equal(replies.at(-1).result.ok, true);
});
