// The stdio bridge (scripts/mcp-stdio.mjs) against a mock OpenStudio HTTP endpoint: messages must be
// forwarded both ways with protocol errors answered locally, and a dead upstream must never hang the
// bridge or its client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const closeUpstream = (child, upstream) => new Promise((resolve) => {
  child.stdin.end();
  child.on('exit', () => { upstream.close(() => resolve()); });
  setTimeout(() => child.kill('SIGKILL'), 8000).unref();
});

const echoHandler = (req, res, body) => {
  const msgs = JSON.parse(body);
  const list = Array.isArray(msgs) ? msgs : [msgs];
  const replies = list.filter((m) => m && m.id != null && m.method)
    .map((m) => ({ jsonrpc: '2.0', id: m.id, result: { echoed: m.method } }));
  res.writeHead(replies.length ? 200 : 202, { 'Content-Type': 'application/json' });
  res.end(replies.length ? JSON.stringify(replies) : '');
};

test('requests, batches and notifications are forwarded; garbage gets a parse error', async () => {
  const upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => echoHandler(req, res, body));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const run = spawn(process.execPath, ['scripts/mcp-stdio.mjs', '--url', `http://127.0.0.1:${upstream.address().port}/mcp`], { cwd: root });
  const lines = [];
  run.stdout.on('data', (d) => lines.push(...d.toString().split('\n').filter((l) => l.trim())));
  const waitFor = async (n, ms = 4000) => {
    const deadline = Date.now() + ms;
    while (lines.length < n && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    return lines;
  };

  run.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  run.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  run.stdin.write('[{"jsonrpc":"2.0","id":2,"method":"tools/list"},{"jsonrpc":"2.0","method":"notifications/x"}]\n');
  run.stdin.write('{oops\n');
  await waitFor(3);

  // replies are id-matched, so they may come back in any order
  const byId = (id) => lines.map((l) => JSON.parse(l)).find((m) => m.id === id);
  assert.deepEqual(byId(1), { jsonrpc: '2.0', id: 1, result: { echoed: 'ping' } });
  assert.deepEqual(byId(2), { jsonrpc: '2.0', id: 2, result: { echoed: 'tools/list' } }, 'the notification is not answered, the rest of the batch is');
  assert.deepEqual(byId(null), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  assert.equal(lines.length, 3, 'the notification produced no output');
  await closeUpstream(run, upstream);
});

test('a dead upstream answers each request with an error and the bridge still exits', { timeout: 20000 }, async () => {
  // this upstream reads the request and then kills the socket: fetch would hang forever without a deadline
  const upstream = createServer((req) => { req.on('data', () => {}); req.on('end', () => req.destroy()); });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const run = spawn(process.execPath, ['scripts/mcp-stdio.mjs', '--url', `http://127.0.0.1:${upstream.address().port}/mcp`], {
    cwd: root, env: { ...process.env, OPENSTUDIO_MCP_TIMEOUT_MS: '1500' },
  });
  const lines = [];
  run.stdout.on('data', (d) => lines.push(...d.toString().split('\n').filter((l) => l.trim())));

  run.stdin.write('{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
  const deadline = Date.now() + 10000;
  while (!lines.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(lines.length, 'the hung request must still get an answer');
  const msg = JSON.parse(lines[0]);
  assert.equal(msg.id, 7);
  assert.equal(msg.error.code, -32603);

  // stdin closing must end the process even with work in flight
  const exited = new Promise((resolve) => run.on('exit', resolve));
  run.stdin.end();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still-running'), 5000))]);
  assert.notEqual(code, 'still-running', 'the bridge must exit when stdin closes');
  upstream.close();
});

async function bridge(t, handle, args = []) {
  const upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    handle(req, res, JSON.parse(body));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + upstream.address().port + '/mcp';
  const child = spawn(process.execPath, ['scripts/mcp-stdio.mjs', '--url', url, ...args], {
    cwd: root, env: { ...process.env, OPENSTUDIO_APP: '/does-not-exist-in-this-test/openstudio', OPENSTUDIO_MCP_TIMEOUT_MS: '1800' },
  });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  const done = new Promise((resolve) => child.on('close', resolve));
  t.after(() => { child.kill('SIGKILL'); upstream.closeAllConnections(); upstream.close(); });
  return {
    send(msg) { child.stdin.write(JSON.stringify(msg) + '\n'); },
    async finish() {
      child.stdin.end();
      assert.equal(await done, 0, err);
      return { replies: out.split('\n').filter(Boolean).map((s) => JSON.parse(s)), err };
    },
  };
}

test('the bridge mirrors modern metadata and encoded tool names into HTTP headers', { timeout: 10000 }, async (t) => {
  const seen = [];
  const io = await bridge(t, (req, res, msg) => {
    seen.push(req.headers);
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete' } }));
  });
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  io.send({ jsonrpc: '2.0', id: 'test', method: 'tools/call', params: { name: 'écho', _meta } });
  const { replies } = await io.finish();
  assert.equal(replies[0]?.id, 'test');
  assert.equal(seen[0]['mcp-protocol-version'], '2026-07-28');
  assert.equal(seen[0]['mcp-method'], 'tools/call');
  assert.equal(seen[0]['mcp-name'], '=?base64?' + Buffer.from('écho').toString('base64') + '?=');
});

test('responses cut off after headers and missing batch results each get an ID-matched error', { timeout: 10000 }, async (t) => {
  const io = await bridge(t, (req, res, msg) => {
    if (Array.isArray(msg)) {
      res.end(JSON.stringify([{ jsonrpc: '2.0', id: 'b', result: {} }]));
    } else {
      res.writeHead(200, { 'Content-Length': '200' });
      res.write('{"jsonrpc":"2.0"');
      setTimeout(() => res.destroy(), 50);
    }
  });
  const request = (id) => ({ jsonrpc: '2.0', id, method: 'ping' });
  io.send(request(1));
  io.send([request('b'), request('c')]);
  const { replies } = await io.finish();
  assert.equal(replies.length, 3);
  for (const id of [1, 'c']) assert.equal(replies.find((r) => r.id === id)?.error.code, -32603);
  assert.deepEqual(replies.find((r) => r.id === 'b').result, {});
});

test('an interrupted edit cannot be replayed through --launch', { timeout: 10000 }, async (t) => {
  let edits = 0;
  const io = await bridge(t, (req, res) => { edits++; res.destroy(); }, ['--launch']);
  io.send({ jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'add_channel' } });
  const { replies, err } = await io.finish();
  assert.equal(edits, 1);
  assert.equal(replies[0]?.id, 19);
  assert.doesNotMatch(err, /starting it/);
  assert.match(replies[0].error.message, /check.*project|may have/i);
});

test('cancelling an in-flight stdio request disconnects its HTTP response without cancelling other calls', { timeout: 10000 }, async (t) => {
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  let closed = false;
  const io = await bridge(t, (req, res, msg) => {
    if (msg.id === 'busy') {
      res.on('close', () => { closed = true; });
      ready();
    } else if (msg.id) {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
    } else {
      res.writeHead(202).end();
    }
  });
  io.send({ jsonrpc: '2.0', id: 'busy', method: 'tools/call', params: { name: 'render_audio' } });
  await started;
  io.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'busy' } });
  io.send({ jsonrpc: '2.0', id: 'next', method: 'ping' });
  const { replies } = await io.finish();
  assert.deepEqual(replies.map((r) => r.id), ['next']);
  assert.ok(closed);
});

test('a large final reply is flushed intact when the client closes its input', { timeout: 10000 }, async (t) => {
  const text = '🎹'.repeat(120000);
  const io = await bridge(t, (req, res, msg) => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { text } })));
  io.send({ jsonrpc: '2.0', id: 15, method: 'tools/list' });
  const { replies } = await io.finish();
  assert.equal(replies[0].result.text.length, text.length);
});
