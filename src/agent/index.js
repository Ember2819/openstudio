// MCP tool layer. The native side hosts the actual MCP server (src-tauri/src/mcp/); this module defines the tools it
// exposes, runs them against the live project, and reports back. Every tool works through the same Store /
// Transport / Engine the UI uses. The native bridge enforces the user's current access mode.
import { arrayBufferToBase64 } from '../util.js';
import { AgentSession } from './session.js';
import { createEditTool } from './edits.js';
import { AudioResult, ToolError } from './helpers.js';
import { validate } from './schema.js';
import { tools as projectTools } from './tools/project.js';
import { tools as catalogTools } from './tools/catalog.js';
import { tools as sampleTools } from './tools/samples.js';
import { tools as padTools } from './tools/pads.js';
import { tools as channelTools } from './tools/channels.js';
import { tools as patternTools } from './tools/patterns.js';
import { tools as playlistTools } from './tools/playlist.js';
import { tools as mixerTools } from './tools/mixer.js';
import { tools as automationTools } from './tools/automation.js';
import { tools as renderTools } from './tools/render.js';
import { tools as uiTools } from './tools/ui.js';
import { tools as theoryTools } from './tools/theory.js';
import { tools as composeTools } from './tools/compose.js';
import { tools as produceTools } from './tools/produce.js';

export const TOOLS = [
  createEditTool(runTool), ...theoryTools, ...produceTools, ...composeTools, ...projectTools, ...catalogTools, ...channelTools, ...sampleTools, ...padTools, ...patternTools, ...playlistTools, ...mixerTools, ...automationTools, ...renderTools, ...uiTools,
];

/** What clients see in tools/list. */
export const describeTools = (tools = TOOLS) => tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }));

/**
 * Run one tool. Resolves to { ok: true, value } or { ok: false, error }; never throws, so a bad call
 * cannot take the app down. Unexpected exceptions are logged and reported with their message.
 */
export async function runTool(app, name, args = {}, tools = TOOLS) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Unknown tool: ${name}` };
  try {
    app.signal?.throwIfAborted();
    const problem = validate(tool.inputSchema, args);
    if (problem) return { ok: false, error: `Invalid arguments for ${name}: ${problem}` };
    const response = await tool.run(args, app);
    const value = response instanceof AudioResult ? response.value : response;
    // Only the tool can attach a WAV. Keep it out of the text result
    // and structuredContent so clients receive the bytes just once.
    const result = { ok: true, value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) };
    if (response instanceof AudioResult) result.wav = arrayBufferToBase64(response.wav);
    return result;
  } catch (err) {
    if (app.signal?.aborted || err.name === 'AbortError') return { ok: false, error: 'Request cancelled' };
    if (!(err instanceof ToolError || err instanceof RangeError)) console.error(`[agent] ${name} failed`, err);
    return { ok: false, error: err?.message || String(err) };
  }
}

function fileAccess(api, signal) {
  return {
    async read(path) {
      signal?.throwIfAborted();
      const data = await api.readFile(path).catch((e) => { throw new ToolError(e.message); });
      signal?.throwIfAborted();
      return data;
    },
    exportBatch: api.exportBatch,
    write(path, data, batch) {
      signal?.throwIfAborted();
      return api.writeFile(path, data, batch).catch((e) => { throw new ToolError(e.message); });
    },
  };
}

/**
 * Connect the app to the MCP server running on the native side. Resolves to the agent handle
 * ({ url, on('activity') }) or null when the server is disabled.
 */
export async function installAgent(app) {
  const api = globalThis.window?.studioAPI?.agent;
  const info = api ? await api.info().catch(() => null) : null;
  if (!info) return null;

  app.files = fileAccess(api);
  const agent = new AgentSession(info, api);

  // one call at a time: tools edit shared state and some (render) are async
  let queue = Promise.resolve();
  await api.register(describeTools(), (name, args, signal, access) => {
    // A Run sent under the previous mode can still be in transit when
    // Settings cancels the local queue. Never adopt it into the new one.
    if (agent.saving || access !== agent.access) return { ok: false, error: 'Request cancelled because MCP access changed.' };
    const session = app.store.session;
    const job = queue.then(async () => {
      if (signal?.aborted) return { ok: false, error: 'Request cancelled' };
      if (session !== app.store.session) return { ok: false, error: 'The project changed while this request was queued. Read the current project and try again.' };
      const context = Object.assign(Object.create(app), { signal, files: fileAccess(api, signal) });
      return runTool(context, name, args);
    });
    queue = job.catch(() => {});
    return job;
  }, (event) => agent.activity(event));
  app.agent = agent;
  app.emit?.('agent', agent);
  return agent;
}
