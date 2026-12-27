// Exercise the native window-close path without actually exiting the harness.
(async () => {
  const a = window.openstudio;
  const api = window.studioAPI;
  const original = api.exit;
  let exits = 0;
  api.exit = async () => { exits++; };
  const log = [];
  const ok = (name, cond) => log.push(`${cond ? 'ok' : 'FAIL'} ${name}`);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (fn) => { for (let i = 0; i < 80 && !fn(); i++) await wait(25); return fn(); };
  const dialog = () => document.querySelector('.modal-unsaved');
  const click = (text) => [...dialog().querySelectorAll('button')].find((b) => b.textContent === text).click();
  a.store.addPattern('Work');
  await api.requestClose();
  ok('native close asks about unsaved work', await until(dialog));
  if (!dialog()) return log.join('\n');
  ok('Save is the default, not Discard', document.activeElement.textContent === 'Save');
  await api.requestClose();
  await wait(80);
  ok('repeated quit requests show one dialog', document.querySelectorAll('.modal-unsaved').length === 1);
  click('Cancel');
  await wait(80);
  ok('cancel keeps the edit live', !dialog() && a.store.dirty && exits === 0);
  await api.requestClose();
  await until(dialog);
  click('Discard');
  ok('discard closes only after cleanup', await until(() => exits === 1) && !a.store.dirty && !dialog());
  api.exit = original;
  return log.join('\n');
})()
