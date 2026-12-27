import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './agent-fixture.mjs';
import { installAgent } from '../src/agent/index.js';
import { buildMidi } from '../src/midifile.js';

let page;
let replies;
let read;
const invoke = async (cmd, args) => {
  switch (cmd) {
    case 'agent_info': return { url: 'http://127.0.0.1:6736/mcp', port: 6736 };
    case 'agent_register': page = args.onCall; break;
    case 'agent_read_file': return read(args);
    case 'agent_result': replies.push(args); break;
    case 'window_title': break;
    default: throw new Error('Unexpected API call ' + cmd);
  }
};
globalThis.window = Object.assign(new EventTarget(), { __TAURI__: { core: { invoke, Channel: class {} } } });
await import('../src/native.js');

const send = (id, name, args = {}) => page.onmessage({ id, name, args, type: 'run' });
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
