import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentSession } from '../src/agent/session.js';

test('activity is bounded and does not retain request or reply data', () => {
  const agent = new AgentSession({ access: 'inspect' }, {});
  agent.activity({ id: 0, name: 'render_audio', status: 'running', args: { secret: 'private path' } });
  for (let i = 1; i < 50; i++) {
    agent.activity({ id: i, name: 'open_project', status: 'blocked', args: { path: 'private path' }, result: { secret: true } });
  }
  assert.equal(agent.rows.length, 24);
  assert.equal(agent.rows[0].name, 'render_audio');
  assert.equal(agent.rows[1].id, 49);
  assert.equal(agent.calls, 49);
  assert.doesNotMatch(JSON.stringify(agent.rows), /private|secret|args|result/);
  agent.clear();
  assert.equal(agent.rows.length, 1);
  agent.activity({ id: 0, name: 'render_audio', status: 'cancelled' });
  assert.equal(agent.rows[0].status, 'cancelled');
  assert.ok(agent.rows[0].ms >= 0);
  assert.equal(agent.active.size, 0);
});

test('distinguish session-only access from a failed change and support retry', async () => {
  let reply = async () => 'disk full';
  const agent = new AgentSession({ access: 'edit' }, { setAccess: () => reply() });
  await agent.setAccess('paused');
  assert.equal(agent.access, 'paused');
  assert.match(agent.warning, /session only/);
  reply = async () => null;
  await agent.setAccess('paused');
  assert.equal(agent.warning, '');
  reply = async () => { throw new Error('offline'); };
  await agent.setAccess('inspect');
  assert.match(agent.warning, /offline/);
  assert.equal(agent.access, 'paused');
  assert.equal(agent.saving, false);
});
