#!/usr/bin/env node
// stdio bridge for MCP clients that cannot speak HTTP: reads newline-delimited JSON-RPC on stdin, forwards each
// message to the running OpenStudio (http://127.0.0.1:6736/mcp), and writes the replies to stdout.
//
//   node scripts/mcp-stdio.mjs [--url http://127.0.0.1:6736/mcp] [--launch]
//
// --launch starts OpenStudio first if it is not running (waits up to 60 s for it): the app OPENSTUDIO_APP points at, or
// the one built in this checkout.
// The URL can also be set with OPENSTUDIO_MCP_URL. Diagnostics go to stderr; stdout carries protocol only.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { builtApp, root } from './app.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const urlArg = args.indexOf('--url');
const url = (urlArg >= 0 ? args[urlArg + 1] : null) || process.env.OPENSTUDIO_MCP_URL || 'http://127.0.0.1:6736/mcp';

const log = (...m) => console.error('[openstudio-mcp]', ...m);
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Generous: tool calls in the app may legitimately run for up to 5 minutes. Without a deadline, a request
// whose socket dies mid-flight (app quit, crash) would hang this process — and the MCP client — forever.
// OPENSTUDIO_MCP_TIMEOUT_MS overrides it (used by the tests).
const FORWARD_TIMEOUT_MS = Number(process.env.OPENSTUDIO_MCP_TIMEOUT_MS) || 6 * 60 * 1000;

const endpoint = new URL(url);
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
const requests = new Map();

function headersFor(msg) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const version = msg?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (!version) return headers;
  headers['Mcp-Protocol-Version'] = version;
  headers['Mcp-Method'] = msg.method;
  const name = msg.method === 'resources/read' ? msg.params.uri
    : ['tools/call', 'prompts/get'].includes(msg.method) ? msg.params.name : null;
  if (typeof name === 'string') {
    headers['Mcp-Name'] = /[^ -~]/.test(name) || name !== name.trim() || name.startsWith('=?base64?')
      ? '=?base64?' + Buffer.from(name).toString('base64') + '?=' : name;
  }
  return headers;
}

function post(msg, signal) {
  return fetch(endpoint, { method: 'POST', headers: headersFor(msg), body: JSON.stringify(msg), signal });
}

let launching = null;
async function launchApp() {
  if (!launching) {
    launching = (async () => {
      log('OpenStudio is not running — starting it');
      const app = process.env.OPENSTUDIO_APP || builtApp('release') || builtApp('debug');
      if (!app) throw new Error('OpenStudio has not been built here. Run `npm run build:debug`, or point OPENSTUDIO_APP at the app you downloaded');
      const child = spawn(app, endpoint.port ? ['--mcp-port=' + endpoint.port] : [], { cwd: root, detached: true, stdio: 'ignore' });
      let failed = null;
      child.on('error', (err) => { failed = err; });
      child.unref();
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline && !failed) {
        await sleep(250);
        try {
          const res = await post({ jsonrpc: '2.0', id: 'probe', method: 'ping' }, AbortSignal.timeout(1000));
          if (res.ok && (await res.json()).id === 'probe') return;
        } catch { /* not up yet */ }
      }
      throw failed ?? new Error('OpenStudio did not start within 60 s');
    })().finally(() => { launching = null; });
  }
  return launching;
}

const error = (id, message, code = -32603) => send({ jsonrpc: '2.0', id, error: { code, message } });

function cancel(id) {
  const job = requests.get(id);
  if (!job) return;
  requests.delete(id);
  job.waiting.delete(id);
  // Each normal request has its own HTTP response. A legacy batch shares one.
  if (!job.waiting.size) job.abort.abort();
}

async function forward(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return error(null, 'Parse error', -32700); }
  if (msg?.method === 'notifications/cancelled' && msg.id === undefined) {
    cancel(msg.params?.requestId);
    return;
  }
  const list = Array.isArray(msg) ? msg : [msg];
  if (!list.length) return error(null, 'Empty batch', -32600);
  const job = { waiting: new Set(), abort: new AbortController() };
  for (const m of list) {
    if (m?.jsonrpc !== '2.0' || typeof m.method !== 'string') return error(null, 'Expected a JSON-RPC request or notification', -32600);
    if (m.id === undefined) continue;
    if (!['string', 'number'].includes(typeof m.id)) return error(null, 'Invalid request id', -32600);
    if (job.waiting.has(m.id) || requests.has(m.id)) return error(m.id, 'A request with this id is already pending', -32600);
    job.waiting.add(m.id);
  }
  for (const id of job.waiting) requests.set(id, job);
  const signal = () => AbortSignal.any([job.abort.signal, AbortSignal.timeout(FORWARD_TIMEOUT_MS)]);
  const fail = (message) => { for (const id of job.waiting) error(id, message); };
  let sent = false;
  try {
    let res;
    try {
      res = await post(msg, signal());
    } catch (err) {
      // Only a refused connection proves the request was never accepted.
      // Retrying a timed-out or reset write could apply the same edit twice.
      if (err.cause?.code !== 'ECONNREFUSED' || !flag('launch') || !local) throw err;
      await launchApp();
      job.abort.signal.throwIfAborted();
      res = await post(msg, signal());
    }
    sent = true;
    if (res.status === 202) return fail('OpenStudio accepted a request without returning a result.');
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); }
    catch { return fail('OpenStudio answered ' + res.status + ' with an invalid JSON response.'); }
    for (const response of Array.isArray(body) ? body : [body]) {
      const id = response?.id;
      if (!job.waiting.has(id) || response.jsonrpc !== '2.0' || (!response.error && !('result' in response))) continue;
      send(response);
      job.waiting.delete(id);
      requests.delete(id);
    }
    fail(body?.error?.message || 'OpenStudio did not return a matching result. Check the project before retrying the operation.');
  } catch (err) {
    if (job.abort.signal.aborted) return;
    if (err.cause?.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
      fail('Cannot reach OpenStudio at ' + url + ' (' + (err.cause?.code || err.message) + '). Start the app or add --launch to this command.');
    } else {
      const why = err.name === 'TimeoutError' ? 'request timed out' : sent ? 'incomplete response' : err.cause?.code || err.message;
      fail('OpenStudio at ' + url + ' did not answer (' + why + '). The operation may have run. Check the project before retrying.');
    }
  } finally {
    for (const id of job.waiting) requests.delete(id);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line.trim()) forward(line).catch((err) => log(err.message));
});
// Let active requests and stdout drain naturally after EOF. process.exit()
// truncates large JSON responses when the client reads through a pipe.
