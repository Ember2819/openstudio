// The runner gives this script a private profile and an ephemeral MCP port.
(async () => {
  const a = window.openstudio, q = (selector) => document.querySelector(selector);
  const waitFor = async (condition) => {
    const until = performance.now() + 10000;
    while (!condition()) {
      if (performance.now() > until) throw new Error('Agent panel timed out');
      await new Promise((done) => setTimeout(done, 10));
    }
  };
  await waitFor(() => a.agent);
  const agent = a.agent;
  const log = [];
  const check = (name, pass) => log.push((pass ? 'ok ' : 'FAIL ') + name);
  a.actions.showAgents();
  const active = () => q('.agent-modes [aria-pressed=true]').dataset.mode;
  check('private server opens in Edit and shows its assigned endpoint', active() === 'edit' && q('.agent-url').textContent === agent.url && agent.port > 0);
  const clipboard = window.studioAPI.copyText;
  let copied;
  try {
    window.studioAPI.copyText = async (text) => { copied = text; };
    const field = q('.agent-pair select');
    field.value = 'Codex';
    q('.agent-pair .primary').click();
    check('chosen quickstart contains the actual endpoint and client', copied.includes('codex mcp add openstudio --url ' + agent.url));
    q('.agent-pair button').click();
    check('plain endpoint copy omits the prompt', copied === agent.url);
  } finally { window.studioAPI.copyText = clipboard; }
  const control = q('.agent-modes [data-mode=inspect]');
  control.focus();
  control.click();
  await waitFor(() => !agent.saving);
  check('Inspect takes effect in the native bridge', active() === 'inspect' && (await window.studioAPI.agent.info()).access === 'inspect' && !agent.warning);
  agent.activity({ id: 1, name: 'get_project', status: 'running' });
  check('activity keeps access controls focused and marks the toolbar busy', document.activeElement === control && q('.tb-agent').dataset.state === 'busy');
  agent.activity({ id: 1, name: 'get_project', status: 'done' });
  agent.activity({ id: 2, name: 'screenshot', status: 'blocked' });
  check('blocked and completed calls appear newest first', q('.agent-call').dataset.status === 'blocked' && q('.agent-call:last-child').dataset.status === 'done');
  q('.agent-calls').closest('section').querySelector('button').click();
  check('clear removes finished calls', !q('.agent-call') && agent.recent.length === 0);
  a.prefs.close();
  q('.tb-agent').click();
  check('toolbar opens Agent settings and restores the right mode', a.prefs.isOpen() && active() === 'inspect');
  return log.join('\n');
})();
// @relaunch
(async () => {
  const a = window.openstudio, q = (selector) => document.querySelector(selector);
  const until = performance.now() + 10000;
  while (!a.agent && performance.now() < until) await new Promise((done) => setTimeout(done, 20));
  q('.tb-agent').click();
  const inspect = a.prefs.isOpen() && a.agent.access === 'inspect' && q('.agent-modes .on').dataset.mode === 'inspect' && !a.agent.rows.length;
  await a.agent.setAccess('paused');
  const paused = q('.tb-agent').dataset.state === 'paused' && (await window.studioAPI.agent.info()).access === 'paused';
  return (inspect ? 'ok ' : 'FAIL ') + 'Inspect survives a restart without the previous activity\n' +
    (paused ? 'ok ' : 'FAIL ') + 'Paused updates both the toolbar and native mode';
})();
