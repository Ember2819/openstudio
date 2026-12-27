// Real WebView measurements at the native minimum and around toolbar layout changes.
(async () => {
  const a = window.openstudio;
  const log = [];
  const ok = (name, value) => log.push((value ? 'ok ' : 'FAIL ') + name);
  const q = (selector) => document.querySelector(selector);
  const key = (code, ctrlKey = false) => document.body.dispatchEvent(new KeyboardEvent('keydown', {
    code, key: code.slice(-1).toLowerCase(), ctrlKey, bubbles: true, cancelable: true,
  }));
  const bar = q('#toolbar');
  const widths = [960, 980, 995, 996, 1010, 1041, 1070, 1071, 1111, 1130, 1131, 1160, 1161, 1200, 1250, 1251,
    1260, 1280, 1281, 1320, 1321, 1366, 1390, 1391, 1400, 1430, 1431, 1440, 1460, 1500, 1520, 1521, 1581,
    1660, 1661, 1680, 1720, 1849, 1850, 1920];
  const overflow = [];
  for (const stress of [false, true]) {
    if (stress) {
      a.store.project.name = 'Long name '.repeat(20);
      a.store.project.timeSig = [32, 16];
      a.transport.setBpm(124.755);
      a.toolbar.refreshProject();
      a.toolbar.setUpdateAvailable('v88');
    }
    for (const width of widths) {
      bar.style.width = width + 'px';
      const fits = [...bar.querySelectorAll('.tb-row, .time-digits, .tempo-box')].every((el) => el.scrollWidth <= el.clientWidth + 1);
      const visible = [...bar.querySelectorAll('.toggles button span')].every((el) => el.getBoundingClientRect().width > 0);
      if (!fits || !visible || q('.scrub-track').clientWidth < 36) overflow.push(width);
    }
  }
  ok('every transport, seek bar and window selector fits' + (overflow.length ? ' (failed widths ' + overflow.join(', ') + ')' : ''), !overflow.length);
  bar.style.width = '';
  a.toolbar.setUpdateAvailable(null);
  a.store.resetToDefault();
  q('.tb-export').click();
  ok('export menu exposes the available formats', ['WAV', 'FLAC', 'MP3', 'stems', 'MIDI'].every((s) => q('.menu')?.textContent.includes(s)));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  q('.rec-options').click();
  ok('recording source is discoverable by left click', /Audio into the playlist/.test(q('.menu')?.textContent));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

  const notes = [];
  a.on('keyboardNote', (e) => notes.push(e));
  key('KeyZ');
  a.input.noteOn('ext', 48, 0.8, 'external');
  key('KeyT', true);
  ok('disabling typing piano releases a held key', notes.some((n) => n.pitch === 60 && !n.on));
  ok('external MIDI note remains held', !notes.some((n) => n.pitch === 48 && !n.on));
  const count = notes.length;
  key('KeyZ');
  ok('disabled typing keys no longer trigger notes', notes.length === count && q('.typing-piano').getAttribute('aria-pressed') === 'false');
  a.input.noteOff('ext');
  q('.typing-piano').click();
  ok('typing piano toggle shows enabled state', q('.typing-piano').getAttribute('aria-pressed') === 'true');
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  a.actions.loadDemo();
  const app = q('#app');
  app.style.width = '960px';
  app.style.height = '600px';
  await settle();
  const rack = a.wm.get('rack'), playlist = a.wm.get('playlist');
  const divider = q('.workspace-divider');
  const natural = rack.h;
  ok('seven channel rows and the add button fit at minimum size',
    q('.cr-rows').children.length === 7 && q('.cr-scroll').scrollHeight <= q('.cr-scroll').clientHeight + 1 &&
    q('.cr-add').offsetWidth > 60 && rack.titleExtra.scrollWidth === rack.titleExtra.clientWidth);
  const resize = (key) => divider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  resize('ArrowUp');
  ok('a keyboard resize moves both editors and saves the split',
    rack.h < natural && playlist.y === rack.h + divider.offsetHeight && Number(localStorage.getItem('openstudio.rack-split')) > 0);
  divider.dispatchEvent(new MouseEvent('dblclick'));
  ok('double-click fits the channels again', rack.h === natural && localStorage.getItem('openstudio.rack-split') === null);
  rack.toggleCollapse();
  ok('the playlist reclaims the minimized rack', divider.hidden && playlist.y === rack.el.offsetHeight + 6);
  rack.toggle();
  ok('rack switch restores the minimized window', !divider.hidden && rack.visible && rack.h === natural);
  playlist.toggleMaximize();
  ok('the divider stays behind a maximized editor', !divider.offsetWidth && playlist.el.offsetHeight === q('#desktop').clientHeight);
  rack.toggle();
  ok('the first press brings a covered editor to the front', rack.visible && a.wm.active === rack);
  playlist.toggleMaximize();
  a.tiler.enter(false);
  ok('only one layout controls the divider in tiled mode', !divider.offsetWidth);
  app.style.height = '760px';
  await settle();
  a.tiler.exit();
  ok('leaving tiling reflows the docked editors', divider.offsetWidth && rack.h > natural && playlist.y + playlist.h === q('#desktop').clientHeight);
  a.tiler.enter();
  a.tiler.exit();
  await settle();
  ok('rapid tiling changes leave no stale transitions', !q('#desktop.tile-anim'));
  resize('Home');
  a.wm.resetLayout();
  ok('reset restores automatic layout', !divider.hidden && rack.h > natural && !localStorage.getItem('openstudio.rack-split'));
  return log.join('\n');
})()
