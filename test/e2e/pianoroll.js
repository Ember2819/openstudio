// Exercise the real canvas, scroll ranges and project model in the WebView.
(async () => {
  const a = window.openstudio, store = a.store, transport = a.transport;
  const log = [];
  const ok = (label, value) => log.push(`${value ? 'ok' : 'FAIL'} ${label}`);
  const wait = (ms = 60) => new Promise((done) => setTimeout(done, ms));
  const piano = a.wm.get('piano');
  const q = (selector) => piano.el.querySelector(selector);
  const root = q('.pr-root'), grid = q('.pr-scroller'), spacer = q('.pr-spacer'), ruler = q('.pr-ruler');
  const key = (key, code, props = {}) => root.dispatchEvent(new KeyboardEvent('keydown', { key, code, ...props, bubbles: true, cancelable: true }));
  const px = () => spacer.getBoundingClientRect().width / (store.patternSteps(store.currentPattern) + 2 * store.barSteps);
  const row = () => spacer.getBoundingClientRect().height / 128;
  const center = () => 127.5 - (grid.scrollTop + grid.clientHeight / 2) / row();
  const visible = (step, pitch) => {
    const x = step * px() - grid.scrollLeft, y = (127 - pitch) * row() - grid.scrollTop;
    return x >= 0 && x <= grid.clientWidth && y >= 0 && y + row() <= grid.clientHeight;
  };
  const captures = [grid, ruler].map((el) => {
    const capture = el.setPointerCapture;
    el.setPointerCapture = () => {}; // synthetic pointer events have no OS capture
    return () => { el.setPointerCapture = capture; };
  });
  function pointer(el, type, step, pitch, extra = {}) {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: r.left + step * px() - grid.scrollLeft,
      clientY: r.top + (el === grid ? (127.5 - pitch) * row() - grid.scrollTop : 9), ...extra,
    }));
  }
  const click = (el, step, pitch, props) => {
    pointer(el, 'pointerdown', step, pitch, props);
    pointer(el, 'pointerup', step, pitch, props);
  };
  a.actions.loadDemo();
  store.selectChannel(store.project.channels[5].id);
  store.selectPattern(store.project.patterns[2].id);
  piano.show();
  if (!piano.maximized) piano.toggleMaximize();
  await wait(350);
  const initialScale = px();
  ok('maximizing the opening view fits the pattern and its pitch range', Math.abs(center() - 58.5) < 1 &&
    Math.abs(initialScale * 32 - grid.clientWidth + 14) < 2 && visible(31, 53) && visible(0, 64));
  const history = store.undoStack.length;
  click(grid, 9, 64);
  key('%', 'Digit5', { shiftKey: true });
  await wait();
  ok('selection zoom frames the clicked note without editing it', px() > initialScale && visible(8, 64) && visible(12, 64) &&
    Math.abs(center() - 64) < 1 && store.undoStack.length === history);
  key('$', 'Digit4', { shiftKey: true });
  ok('previous zoom restores the opening scale and scroll', Math.abs(px() - initialScale) < 0.1 && grid.scrollLeft === 0);
  key('PageUp', 'PageUp');
  ok('Page Up zooms relative to the visible range', px() > initialScale);
  q('.pr-fit').click();
  ok('fit restores the whole pattern', Math.abs(px() - initialScale) < 0.1 && grid.scrollLeft === 0);

  const clip = store.project.playlist.clips.find((c) => c.pat === store.currentPattern.id);
  transport.setMode('song');
  transport.seek(clip.start + 1);
  click(ruler, 4);
  ok('a pattern-local ruler click seeks within the song clip', Math.abs(transport.position() - clip.start - 4) < 1e-5);
  store.project.playlist.tracks[clip.track].mute = true;
  store.emit('playlist');
  click(ruler, 8);
  const alternate = document.querySelector('.toast-btn');
  ok('unreachable positions offer Pattern mode and leave the song paused where it was', alternate?.textContent === 'Use Pattern mode' &&
    Math.abs(transport.position() - clip.start - 4) < 1e-5);
  alternate?.click();
  ok('the Pattern option seeks locally', transport.mode === 'pattern' && Math.abs(transport.position() - 8) < 1e-5);
  for (const restore of captures) restore();
  return log.join('\n');
})()
