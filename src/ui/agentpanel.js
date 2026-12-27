import { h } from '../util.js';
import { claudePrompt, opencodePrompt, codexPrompt, antigravityPrompt, piPrompt } from './agentprompts.js';
import { messageDialog } from './dialog.js';

const MODES = {
  edit: ['Edit', 'Local clients can edit, play audio, capture the window and read or write files. Undo cannot reverse file writes.'],
  inspect: ['Inspect', 'Clients can read this project, browse presets and measure the mix. Editing, playback, screenshots and file access are blocked.'],
  paused: ['Paused', 'Tool calls and project reads are blocked. Clients can still connect and see the list of tools and prompts.'],
};
const CLIENTS = { 'Claude Code': claudePrompt, Codex: codexPrompt, OpenCode: opencodePrompt, Antigravity: antigravityPrompt, Pi: piPrompt };
const STATUS = { running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', blocked: 'Blocked' };
const note = (text) => h('p', { class: 'prefs-note' }, text);

function copyButton(label, getText, primary = false) {
  let timer;
  const btn = h('button', { class: 'btn' + (primary ? ' primary' : '') }, label);
  btn.addEventListener('click', async () => {
    const text = getText();
    try {
      if (window.studioAPI?.copyText) await window.studioAPI.copyText(text);
      else await navigator.clipboard.writeText(text);
      clearTimeout(timer);
      btn.textContent = 'Copied';
      timer = setTimeout(() => { btn.textContent = label; }, 1500);
    } catch {
      messageDialog('Copy failed', 'Select and copy the text below.\n\n' + text);
    }
  });
  return btn;
}

function activityRow({ name, status, time, ms }) {
  const elapsed = ms == null || status === 'blocked' ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
  return h('li', { class: 'agent-call', dataset: { status } },
    h('time', {}, new Date(time).toTimeString().slice(0, 8)),
    h('code', { title: name }, name),
    h('span', {}, elapsed),
    h('span', {}, STATUS[status]));
}

export function renderAgentPanel(agent, body, section, sectionWith) {
  if (!agent) {
    body.replaceChildren(section('MCP server is off',
      note('To connect a local client, start OpenStudio without --no-mcp or OPENSTUDIO_MCP=0.'),
      note('If another app is using the port, start with --mcp-port=0 to choose a free one.')));
    return;
  }
  const summary = h('span', { class: 'agent-summary' });
  const rules = h('p', { class: 'prefs-note', role: 'status' });
  const warning = h('p', { class: 'prefs-note agent-warning', role: 'alert' });
  const buttons = Object.entries(MODES).map(([mode, [label, hint]]) => h('button', {
    dataset: { mode, hint }, onClick: () => agent.setAccess(mode),
  }, label));
  const client = h('select', { 'aria-label': 'MCP client' }, Object.keys(CLIENTS).map((name) => h('option', {}, name)));
  const clear = h('button', { class: 'prefs-link', onClick: () => agent.clear() }, 'Clear');
  const calls = h('ol', { class: 'agent-calls', 'aria-label': 'Recent MCP activity' });
  const empty = note('This session shows the last 24 calls. Arguments and results stay out of the history.');
  body.replaceChildren(
    sectionWith('Local MCP server', summary,
      h('div', { class: 'agent-pair' }, h('code', { class: 'agent-url' }, agent.url), copyButton('Copy URL', () => agent.url))),
    section('Client access',
      h('div', { class: 'prefs-seg agent-modes', role: 'group', 'aria-label': 'Client access' }, buttons), rules, warning),
    section('Connect a client',
      h('div', { class: 'agent-pair' }, h('span', { class: 'select-field' }, client),
        copyButton('Copy quickstart', () => CLIENTS[client.value](agent.url), true)),
      note('Paste the quickstart into your client. For Streamable HTTP, use the URL above.')),
    sectionWith('Recent activity', clear, empty, calls));
  function access() {
    for (const button of buttons) {
      const selected = button.dataset.mode === agent.access;
      button.classList.toggle('on', selected);
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute('aria-disabled', String(agent.saving));
    }
    summary.dataset.mode = agent.access;
    summary.textContent = agent.access === 'paused' ? 'Paused' : 'Listening';
    rules.textContent = MODES[agent.access][1];
    warning.hidden = !agent.warning;
    warning.textContent = agent.warning;
  }
  function refresh() {
    clear.disabled = !agent.recent.length;
    const rows = agent.rows;
    empty.hidden = !!rows.length;
    calls.replaceChildren(...rows.map(activityRow));
  }
  access();
  refresh();
  const offAccess = agent.on('access', access);
  const offActivity = agent.on('activity', refresh);
  return () => { offAccess(); offActivity(); };
}
