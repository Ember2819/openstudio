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
  return log.join('\n');
})()
