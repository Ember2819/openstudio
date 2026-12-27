// The real playlist canvas, pointer capture handlers, keyboard and menus.
(async () => {
  const a = window.openstudio, s = a.store;
  const log = [];
  const ok = (name, value) => log.push((value ? 'ok ' : 'FAIL ') + name);
  const near = (a, b) => Math.abs(a - b) < 1e-5;
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const win = a.wm.get('playlist');
  const q = (selector) => win.body.querySelector(selector);
  const root = q('.pr-root'), grid = q('.pr-scroller');
  const key = (key, code, options) => root.dispatchEvent(new KeyboardEvent('keydown', {
    key, code, ...options, bubbles: true, cancelable: true,
  }));
  win.show();
  if (!win.maximized) win.toggleMaximize();
  s.project.bpm = 120;
  a.ui.snap = 'step';
  const b = new AudioBuffer({ sampleRate: 44100, numberOfChannels: 1, length: 44100 * 6 });
  b.getChannelData(0).fill(0.25);
  const id = s.addSample('Room take', new ArrayBuffer(4), b);
  s.addClip({ type: 'audio', sampleId: id, track: 0, start: 0, len: 36 });
  s.addClip({ type: 'audio', sampleId: id, track: 1, start: 24, len: 36 });
  s.emit('playlist');
  await settle();
  q('.pl-fit').click();
  await settle();
  const clips = () => s.project.playlist.clips;
  const first = () => clips()[0], second = () => clips()[1];
  const row = q('.pl-head').offsetHeight;
  const px = q('.pr-spacer').getBoundingClientRect().width / (96 * 16);
  grid.setPointerCapture = () => {};
  function pointer(type, x, y, options) {
    const rect = grid.getBoundingClientRect();
    grid.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 34, button: 0,
      clientX: rect.left + x - grid.scrollLeft, clientY: rect.top + y - grid.scrollTop, ...options,
    }));
  }
  function drag(x, y, dx, dy, options) {
    pointer('pointerdown', x, y, options);
    pointer('pointermove', x + dx / 2, y + dy / 2, options);
    pointer('pointerup', x + dx, y + dy, options);
  }
  function choose(label) {
    const option = Array.from(document.querySelectorAll('.menu-item')).find((v) => v.querySelector('.m-label').textContent === label);
    if (!option) throw new Error('Missing menu item ' + label);
    option.click();
  }
  drag(6, 23, 5 * px, 0);
  ok('dragging the triangle sets a snapped fade without trimming', first().fadeIn === 5 && first().start === 0 && first().len === 36);
  s.undo();
  ok('one undo restores the recording after a multi-event drag', !first().fadeIn && !first().fadeInCurve);
  s.redo();
  drag(2.5 * px, 19 + (row - 20) / 2, 0, -20);
  ok('dragging the point bends the audible curve', near(first().fadeInTension, 0.4));
  const gainY = row - 5;
  drag(18 * px, gainY, 0, 30);
  ok('the lower handle sets clip gain in dB', near(first().gain, 10 ** (-6 / 20)));
  pointer('pointerdown', 18 * px, gainY, { button: 2 });
  choose('Copy gain');
  pointer('pointerdown', 42 * px, row + gainY, { button: 2 });
  choose('Paste gain');
  ok('the gain handle menu copies a value without erasing the clip', clips().length === 2 && second().gain === first().gain);
  pointer('pointerdown', 18 * px, gainY, { altKey: true });
  ok('Alt-click resets just this gain', first().gain == null && second().gain < 1);
  pointer('pointerdown', 5 * px, 23, { button: 2 });
  choose('Smooth');
  ok('switching shapes keeps the bend', first().fadeInCurve === 'smooth' && near(first().fadeInTension, 0.4));
  pointer('pointerdown', 5 * px, 23, { altKey: true });
  ok('reset clears the whole fade', !first().fadeIn && !first().fadeInCurve && !first().fadeInTension);
  key('a', 'KeyA', { ctrlKey: true });
  pointer('pointerdown', 36 * px - 7, 23, { button: 2 });
  choose('Crossfade with next clip');
  ok('a crossfade spans exactly the overlap across two lanes', first().fadeOut === 12 && second().fadeIn === 12 &&
    first().fadeOutCurve === 'equalPower' && second().fadeInCurve === 'equalPower');
  const mid = 20 + (row - 22) * (1 - Math.SQRT1_2);
  drag(30 * px, mid, 0, 11);
  ok('crossfade bends stay complementary', near(first().fadeOutTension, -0.22) && near(second().fadeInTension, 0.22));
  s.undo();
  ok('one undo restores both sides', !first().fadeOutTension && !second().fadeInTension && first().fadeOut === 12);
  key('F', 'KeyF', { shiftKey: true });
  ok('Shift+F hides the handles', q('.pl-fades').getAttribute('aria-pressed') === 'false');
  q('.pl-fades').click();
  pointer('pointerdown', 24 * px, 23);
  pointer('pointerup', 21.5 * px, 23, { altKey: true });
  ok('Alt after pointer-down temporarily frees the grid', Math.abs(first().fadeOut - 14.5) < 1.5 / px);
  first().fadeOut = second().fadeIn = 0;
  second().track = 0;
  key('d', 'KeyD', { ctrlKey: true });
  s.emit('playlist');
  const auto = () => {
    q('.pl-fades').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    choose('Automatic crossfades in this project');
  };
  auto();
  await settle();
  ok('automatic overlap is a project setting and leaves both recordings untouched',
    s.project.playlist.autoCrossfades && !first().fadeOut && !second().fadeIn);
  drag(30 * px, 19 + (row - 20) / 2, 0, -20);
  ok('bending an automatic transition commits the linked sides together',
    first().fadeOut === 12 && second().fadeIn === 12 && near(first().fadeOutTension, -0.4) && near(second().fadeInTension, 0.4));
  s.undo();
  await settle();
  pointer('pointerdown', 36 * px, 23, { altKey: true });
  ok('removing an automatic fade opts out for that clip', second().manualFades && !first().fadeOut);
  s.undo();
  auto();
  ok('turning off automatic fades leaves no generated values', !s.project.playlist.autoCrossfades && !first().fadeOut && !second().fadeIn);
  second().track = 1;
  key('a', 'KeyA', { ctrlKey: true });
  const oldBalance = second().gain;
  pointer('pointerdown', 18 * px, gainY, { button: 2 });
  choose('Normalize as a group to −1 dBFS');
  await settle();
  ok('the group level menu preserves balances at the requested peak',
    near(first().gain * 0.25, 10 ** (-1 / 20)) && near(second().gain / first().gain, oldBalance));
  s.undo();
  ok('group normalization has one undo', first().gain == null && second().gain === oldBalance);
  return log.join('\n');
})()
