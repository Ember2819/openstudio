// Leave target-dependent editors open, then restart on a fresh project.
(async () => {
  const a = window.openstudio;
  const { runTool } = await import('./src/agent/index.js');
  const { id } = a.store.selectedChannel;
  const log = [];
  const check = (name, pass, extra) => log.push((pass ? 'ok ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(extra)));
  const must = async (name, args) => {
    const result = await runTool(a, name, args);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const show = (window, args) => must('show_window', { window, ...args });
  const read = () => must('get_workspace');
  const pos = { track: 4, slot: 7 };
  const before = await read();
  await must('set_effect', { ...pos, type: 'peq' });
  const stale = await runTool(a, 'show_window', { window: 'effect', ...pos, expectedRevision: before.revision });
  check('a stale request cannot bring up a replacement slot', !stale.ok && !a.wm.get('effect').visible);
  const snapshot = a.store.snapshot();
  const invalid = await runTool(a, 'show_window', { window: 'effect', track: 4, slot: 6 });
  check('an empty slot leaves focus alone', !invalid.ok && !a.wm.get('effect').visible);
  const first = await show('effect', { ...pos, maximized: true });
  check('effect target and placement travel through the live editor', first.visible && first.type === 'peq' && first.maximized &&
    first.track === 4 && first.slot === 7 && first.bounds.width > 100 && !!document.querySelector('.eq-tab'), first);
  await show('effect', { ...pos, maximized: true });
  check('repeating the maximize instruction keeps it maximized', a.wm.get('effect').maximized && a.store.snapshot() === snapshot);
  await show('effect', { ...pos, maximized: false });
  const effect = a.wm.get('effect');
  effect.detach();
  effect.setRect(72, 90, 617, 366);
  effect.mgr.persist();
  const settings = await show('settings', { channel: id });
  const state = await read();
  check('workspace reports visible editors, active target and snap', settings.channel === id && state.active === 'settings' &&
    state.snap === a.ui.snap && state.windows.some((w) => w.window === 'effect' && !w.maximized && w.type === 'peq'));
  await new Promise((done) => setTimeout(done, 420));
  const saved = JSON.parse(localStorage.getItem('openstudio.layout.v1'));
  check('settings and effect positions were saved', saved?.effect?.visible && saved?.settings?.visible);
  return log.join('\n');
})();
// @relaunch
(async () => {
  const a = window.openstudio;
  const { runTool } = await import('./src/agent/index.js');
  const state = (await runTool(a, 'get_workspace')).value;
  const empty = state.windows.filter((row) => row.visible && ['effect', 'settings', 'automation'].includes(row.window) &&
    (row.track == null && row.channel == null && row.automation == null || !a.wm.get(row.window).body.textContent.trim()));
  if (a.wm.get('effect').w !== 617 || a.wm.get('effect').x !== 72) return 'FAIL position was discarded';
  return empty.length ? 'FAIL empty editors after restart ' + JSON.stringify(empty) : 'ok a fresh launch does not restore empty editor shells';
})()
