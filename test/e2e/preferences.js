// A listening shortcut control must never outlive the drawer or its tab.
(async () => {
  const a = window.openstudio;
  const { keymap } = await import('./src/keymap.js');
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const q = (selector) => document.querySelector(selector);
  const press = (el, key, code = key, extra = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...extra }));
  const add = (id) => q(`.prefs [data-bind="${id}"]`);
  const tab = (id) => q(`.prefs [data-tab="${id}"]`);
  const active = () => document.activeElement;
  const waiting = () => keymap.capturing || a.tiler.capturing;
  const gear = q('.tb-prefs');
  gear.focus();
  a.prefs.open('keys');
  ok('current preference page has a focused tab and an accessible name', active() === tab('keys') &&
    tab('keys').getAttribute('aria-selected') === 'true' && q('.prefs-body').getAttribute('aria-labelledby') === tab('keys').id);
  press(active(), ' ', 'Space');
  ok('Space on a preference button stays out of the transport', !a.transport.playing);
  press(active(), 'ArrowRight');
  ok('arrow keys switch tabs', active() === tab('windows') && tab('keys').tabIndex === -1);
  press(active(), 'ArrowLeft');
  add('play').click();
  ok('the focused button owns key capture', waiting() && active() === add('play'));
  q('.prefs-head button').click();
  press(document.body, 'F12');
  ok('closing Settings never binds the next key', !waiting() && !keymap.map().has('F12') && active() === gear);
  a.prefs.open('keys');
  add('record').click();
  tab('windows').click();
  ok('changing tab cancels capture', !waiting() && !q('.prefs-chip.listening'));
  add('toggle-tiling').click();
  document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  ok('clicking outside releases a window shortcut', !waiting());
  add('toggle-tiling').click();
  press(active(), 'Escape');
  ok('Escape cancels the binding without closing the drawer', !waiting() && a.prefs.isOpen());
  add('toggle-tiling').click();
  press(active(), '+', 'NumpadAdd', { altKey: true });
  ok('the numeric keypad plus is a physical key in tiling shortcuts', a.tiler.bindingMap().get('Alt+Num+') === 'toggle-tiling' && !waiting());
  tab('keys').click();
  press(active(), 'f', 'KeyF', { ctrlKey: true });
  const field = q('.prefs-key-search');
  const find = (text) => { field.value = text; field.dispatchEvent(new Event('input')); };
  const matches = () => [...document.querySelectorAll('.prefs-bind')].filter((el) => el.offsetWidth > 0);
  ok('Ctrl+F keeps shortcut search in the drawer', active() === field);
  find('Ctrl + Shift + R');
  ok('shortcut search matches a binding', matches().length === 1 && matches()[0].contains(add('export-stems')));
  find('Transport tempo');
  press(field, 'ArrowDown');
  ok('search by group and command moves focus to the first match', matches().length === 1 && active() === add('tap-tempo'));
  add('tap-tempo').click();
  press(active(), 'Control', 'ControlLeft', { ctrlKey: true });
  ok('a bare modifier keeps listening', waiting());
  press(active(), 'F12', 'F12', { ctrlKey: true });
  ok('rebinding preserves the filter and keyboard focus', !waiting() && keymap.binds('tap-tempo').includes('Ctrl+F12') &&
    active() === add('tap-tempo') && field.value === 'Transport tempo');
  field.focus();
  find('no such command');
  ok('an empty result hides bindings and the bulk reset', !matches().length && !q('.prefs-match').offsetWidth);
  press(field, 'Escape');
  ok('Escape clears the filter first', field.value === '' && matches().length > 20 && a.prefs.isOpen());
  press(field, ',', 'Comma', { ctrlKey: true });
  ok('the settings shortcut closes a focused search field', !a.prefs.isOpen() && active() === gear);
  a.prefs.open('theme');
  const paper = q('.prefs-theme[data-theme=paper]');
  paper.focus();
  paper.click();
  ok('theme changes retain focus on the chosen card', active().dataset.theme === 'paper' && active().getAttribute('aria-pressed') === 'true');
  press(active(), 'Escape');
  ok('Escape returns to the opener', active() === gear);
  return log.join('\n');
})();

// @relaunch
(async () => {
  const { keymap } = await import('./src/keymap.js');
  const saved = window.openstudio.appearance.state.theme === 'paper' && keymap.binds('tap-tempo').includes('Ctrl+F12') &&
    window.openstudio.tiler.bindingMap().get('Alt+Num+') === 'toggle-tiling';
  localStorage.setItem('openstudio.appearance.v1', JSON.stringify({ theme: 'paper', base: { surface: null, accent: '#235468' } }));
  localStorage.setItem('openstudio.tiling.v1', JSON.stringify({ cfg: { mode: 'tiling', orient: null, binds: { 'toggle-tiling': [null] } },
    columns: [null, { ids: 'old' }, { ids: ['rack', 'playlist', 'rack'] }] }));
  return (saved ? 'ok' : 'FAIL') + ' theme and both kinds of shortcuts survive restart';
})();

// @relaunch
(async () => {
  const a = window.openstudio;
  a.prefs.open('windows');
  const ids = a.tiler.columns.flatMap((c) => c.ids);
  const ok = a.appearance.state.theme === 'paper' && a.appearance.base.accent === '#235468' && !!a.appearance.base.surface &&
    a.tiler.active && ids.includes('playlist') && ids.filter((id) => id === 'rack').length === 1 &&
    a.tiler.bindingMap().get('Alt+T') === 'toggle-tiling' && !!document.querySelector('.prefs-binds');
  return (ok ? 'ok' : 'FAIL') + ' a damaged layout and palette still open a usable desktop and Settings';
})();
