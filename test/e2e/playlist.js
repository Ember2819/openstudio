// Use the real WebView for ruler alignment, zoom anchoring and pointer edits.
(async () => {
  const a = window.openstudio, s = a.store;
  const log = [];
  const ok = (name, value) => log.push((value ? 'ok ' : 'FAIL ') + name);
  const near = (a, b) => Math.abs(a - b) <= 1.1;
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const body = a.wm.get('playlist').body;
  const q = (selector) => body.querySelector(selector);
  const root = q('.pr-root'), grid = q('.pr-scroller');
  const key = (key, code, options) => root.dispatchEvent(new KeyboardEvent('keydown', {
    key, code, ...options, bubbles: true, cancelable: true,
  }));
  const app = document.querySelector('#app');
  app.style.width = '960px';
  app.style.height = '600px';
  a.actions.loadDemo();
  await settle();
  const row = () => q('.pl-head').offsetHeight;
  const scale = () => q('.pr-spacer').getBoundingClientRect().width / (96 * 16);
  const width = grid.clientWidth;
  const startHeight = row(), startScale = scale();
  ok('all demo tracks and bars fit at minimum window size',
    startHeight * 4 <= grid.clientHeight && startScale * 128 < width && startScale * 128 > width - 20);
  ok('track labels and canvas share the same origin', near(q('.pl-head').getBoundingClientRect().top, grid.getBoundingClientRect().top));
  q('.pl-pat.selected').focus();
  const next = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  next();
  ok('picker selection follows the arrow keys', document.activeElement === q('.pl-pat.selected') && s.currentPattern.name === 'Bassline');
  q('.pl-picker-toggle').click();
  await settle();
  ok('hiding the pattern picker returns its space to the ruler', grid.clientWidth > width + 100 &&
    q('.pl-selpat').textContent === 'Bassline' && q('.pl-selpat').offsetWidth && q('.pr-toolbar').scrollWidth <= q('.pr-toolbar').clientWidth + 1);
  q('.pl-picker-toggle').click();
  await settle();
  ok('showing the picker keeps the selected pattern in view', q('.pl-pat.selected').textContent === 'Bassline' &&
    q('.pl-pat.selected').getBoundingClientRect().bottom <= q('.pl-picker').getBoundingClientRect().bottom);
  a.transport.seek(64);
  await settle();
  const playX = () => q('.pr-playhead').getBoundingClientRect().left + 1 - grid.getBoundingClientRect().left;
  ok('playhead follows the ruler at minimum width', near(playX(), 64 * startScale));
  key('PageUp', 'PageUp');
  ok('zoom keeps the center step in view', scale() > startScale && near(grid.scrollLeft, width * 0.15));
  app.style.width = '1366px';
  app.style.height = '768px';
  await settle();
  ok('manual zoom survives resizing', near(scale() * 128, 1.3 * startScale * 128));
  ok('playhead follows the ruler after resize', near(playX(), 64 * scale() - grid.scrollLeft));
  q('.pl-fit').click();
  ok('fit restores the overview at the new width', !grid.scrollLeft && near(grid.clientWidth - 14, scale() * 128));
  const height = row();
  grid.scrollTop = height * 10;
  const rect = grid.getBoundingClientRect();
  grid.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, altKey: true, clientY: rect.top + height, bubbles: true, cancelable: true }));
  await settle();
  ok('vertical zoom keeps the lane under the cursor', row() > height && near(row() * 11, grid.scrollTop + height));
  ok('headers follow vertical scroll', near(q('[data-track="11"]').getBoundingClientRect().top, rect.top + height));
  q('.pl-fit').click();
  key('a', 'KeyA', { ctrlKey: true });
  key('%', 'Digit5', { shiftKey: true });
  ok('zoom to selection frames all four clips', row() > height && near(scale() * 128, grid.clientWidth - 40));
  key('$', 'Digit4', { shiftKey: true });
  ok('previous zoom restores both dimensions', row() === height && near(scale() * 128, grid.clientWidth - 14));
  key('c', 'KeyC', { ctrlKey: true });
  s.resetToDefault();
  key('v', 'KeyV', { ctrlKey: true });
  ok('clipboard cannot paste unresolved pattern IDs from another project', !s.project.playlist.clips.length);
  const headerKey = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  const head = (i) => q('.pl-head[data-track="' + i + '"]');
  const btn = (i, name) => head(i).querySelector('.pl-' + name);
  const lanes = s.project.playlist.tracks;
  btn(1, 'solo').click();
  btn(2, 'solo').click();
  ok('soloed playlist lanes can be combined', lanes[1].solo && lanes[2].solo && head(0).classList.contains('dim'));
  btn(2, 'solo').dispatchEvent(new MouseEvent('click', { shiftKey: true }));
  ok('Shift selects one solo lane', !lanes[1].solo && lanes[2].solo);
  btn(2, 'solo').click();
  Object.assign(lanes[499], { mute: true, mixer: 500, name: 'Renamed externally' });
  s.emit('playlist');
  ok('far headers are not built eagerly', !head(499));
  btn(0, 'track-title').focus();
  headerKey(document.activeElement, 'End');
  headerKey(document.activeElement, 'ArrowRight');
  await settle();
  ok('arrow navigation reaches mute on lane 500 and scrolls the grid with it', document.activeElement === btn(499, 'mute') &&
    near(head(499).getBoundingClientRect().bottom, grid.getBoundingClientRect().bottom));
  ok('external playlist edits appear when the lane enters view',
    btn(499, 'mute').getAttribute('aria-pressed') === 'true' && btn(499, 'route').textContent === 'FX 500' &&
    btn(499, 'head-name').textContent === 'Renamed externally');
  const live = btn(499, 'mute');
  lanes[499].mute = false;
  s.emit('playlist');
  ok('a visible update keeps the same focused button', live === document.activeElement && live.getAttribute('aria-pressed') === 'false');
  ok('all playlist track buttons share one tab stop', body.querySelectorAll('.pl-head button[tabindex="0"]').length === 1);
  headerKey(document.activeElement, 'Home');
  btn(0, 'more').click();
  ok('track options include routing, rename and clear', ['Audio output', 'Rename', 'Clear track']
    .every((s) => document.querySelector('.menu')?.textContent.includes(s)));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  s.resetToDefault();
  // Synthetic events have no system pointer to capture. Exercise the same
  // WebView handlers and coordinate transforms with deterministic paths.
  grid.setPointerCapture = () => {};
  const pointer = (type, step, lane, options) => {
    const rect = grid.getBoundingClientRect();
    grid.dispatchEvent(new PointerEvent('pointer' + type, {
      bubbles: true, cancelable: true, pointerId: 45, button: 0,
      clientX: rect.left + step * scale() - grid.scrollLeft, clientY: rect.top + (lane + 0.55) * row() - grid.scrollTop, ...options,
    }));
  };
  const gesture = (x, y, end, lane, options = {}) => {
    pointer('down', x, y, options);
    pointer('move', end, lane, options);
    pointer('up', end, lane, options);
  };
  const tool = () => q('.pl-tools [aria-pressed=true]').dataset.tool;
  const clips = () => s.project.playlist.clips;
  const positions = () => clips().map((c) => c.start).sort((a, b) => a - b).join(',');
  await settle();
  a.ui.snap = 'step';
  key('@', 'Digit2', { shiftKey: true });
  key('b', 'KeyB');
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyB', key: 'b' }));
  ok('typing piano reserves unmodified letters', tool() === 'draw');
  document.querySelector('.typing-piano').click();
  gesture(4.25, 0, 36.25, 1);
  ok('Draw repositions a single new clip', clips().length === 1 && clips()[0].track === 1 && positions() === '36');
  s.undo();
  ok('one undo removes the entire draw gesture', !clips().length);

  key('b', 'KeyB');
  ok('typing piano off enables the Paint shortcut', tool() === 'paint');
  gesture(48.25, 0, 1, 0);
  ok('Paint fills skipped cells on a backwards drag', positions() === '0,16,32,48');
  pointer('down', 17.5, -0.4);
  ok('the source icon opens clip editing without moving the clip', document.querySelector('.menu')?.textContent.includes('Make unique'));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  key('t', 'KeyT');
  pointer('down', 2, 0);
  pointer('move', 60, 0);
  pointer('move', 1, 0);
  pointer('up', 1, 0);
  ok('Mute applies once per crossed clip on a return pass', clips().length === 4 && clips().every((c) => c.mute));
  s.undo();
  key('d', 'KeyD');
  gesture(1, 0, 60, 0);
  ok('a quick Delete gesture removes even the skipped clips', !clips().length);
  s.undo();
  key('p', 'KeyP');
  gesture(8, 0, 8, 1, { shiftKey: true });
  ok('Shift-drag copies the selected clip to another lane', clips().length === 5 && clips().at(-1).track === 1);
  key('s', 'KeyS');
  gesture(8, 1, 6, 1);
  ok('Slip moves content while preserving both edges', clips().at(-1).offset === 2 && clips().at(-1).start === 0 && clips().at(-1).len === 16);
  key('c', 'KeyC');
  gesture(5, 0, 7, 1, { shiftKey: true });
  ok('diagonal slice cuts both tracks at distinct points', clips().length === 7 &&
    clips().some((c) => c.track === 0 && c.start === 5 && c.offset === 5) &&
    clips().some((c) => c.track === 1 && c.start === 7 && c.offset === 9));
  s.undo();
  ok('slicing across tracks is a single undo', clips().length === 5);
  pointer('down', 5, 0);
  pointer('cancel', 5, 0);
  ok('pointer cancellation drops a pending slice', clips().length === 5);
  key('p', 'KeyP');
  pointer('down', 8, 0);
  pointer('up', 12, 1);
  ok('a fast move includes the final release coordinates', clips().some((c) => c.track === 1 && c.start === 4));
  s.undo();
  pointer('down', 8, 0);
  s.resetToDefault();
  pointer('move', 12, 1);
  pointer('up', 12, 1);
  ok('switching projects cancels pending clip gestures', !clips().length && !s.dirty);
  // Time selection and marker gestures use their own captured pointer.
  const ruler = q('.pl-ruler');
  ruler.setPointerCapture = () => {};
  const at = (type, step, options = {}, y = -16) => {
    const r = ruler.getBoundingClientRect();
    ruler.dispatchEvent(new PointerEvent('pointer' + type, {
      bubbles: true, cancelable: true, pointerId: 11, button: 0,
      clientX: r.left + step * scale() - grid.scrollLeft, clientY: y < 0 ? r.bottom + y : r.top + y, ...options,
    }));
  };
  const loop = () => [s.project.loop?.start, s.project.loop?.end].join(',');
  const ctrl = { ctrlKey: true }, shift = { shiftKey: true };
  s.addClip({ track: 0, pat: s.currentPattern.id, start: 0, len: 32 });
  s.emit('playlist');
  await settle();
  key('@', 'Digit2', shift);
  at('down', 4, shift);
  at('move', 16, shift);
  await settle();
  ok('drag previews bar positions while leaving the playing loop and history alone',
    q('.pl-range').textContent === '1:5 – 2:1' && !s.project.loop && !s.undoStack.length);
  at('cancel', 16, shift);
  at('up', 22, shift);
  ok('pointer cancellation abandons a preview', !s.project.loop && !s.undoStack.length);
  at('down', 3, ctrl);
  at('up', 13, ctrl);
  ok('Ctrl-drag follows grid snap and commits the release position', loop() === '3,13' &&
    a.transport.loopEnabled && document.activeElement === root && s.undoStack.length === 1);
  at('down', 13, {}, -6);
  at('up', 16, {}, -6);
  ok('resize a range without displacing its other end', loop() === '3,16');
  at('down', 9, {}, -6);
  at('up', 13, {}, -6);
  ok('drag the lower strip to move a range intact', loop() === '7,20');
  key('ArrowRight', 'ArrowRight', ctrl);
  ok('move the range by its length from the keyboard', loop() === '20,33');
  key('L', 'KeyL', { ...ctrl, ...shift });
  const field = (name) => document.querySelector('.time-range input[name=' + name + ']');
  const setText = (name, text) => {
    field(name).value = text;
    field(name).dispatchEvent(new Event('input', { bubbles: true }));
  };
  setText('start', '2:1');
  setText('end', '1:1');
  const apply = document.querySelector('.time-range button.primary');
  ok('backward ranges cannot be applied', apply.disabled && field('end').getAttribute('aria-invalid') === 'true');
  setText('start', '1:5');
  setText('end', '1:13');
  apply.click();
  await settle();
  ok('bar and step inputs set both edges at once', loop() === '4,12');
  key('B', 'KeyB', { ...ctrl, ...shift });
  ok('a time duplicate splits through a clip and selects the new range', loop() === '12,20' && positions() === '0,12,20');
  key('Delete', 'Delete', { ...ctrl, repeat: true });
  ok('holding a destructive time shortcut cannot repeat it', loop() === '12,20');
  key('Delete', 'Delete', ctrl);
  ok('delete time closes the gap and clears just that range', !s.project.loop && positions() === '0,12');
  s.undo();
  key('Insert', 'Insert', ctrl);
  ok('insert space moves clips without erasing them', loop() === '12,20' && positions() === '0,20,28');
  s.undo();
  const originalHeight = ruler.getBoundingClientRect().height;
  s.project.markers = [{ id: s.uid(), name: 'Break', step: 8 }];
  s.emit('playlist');
  await settle();
  ok('markers have a separate row above bar numbers', ruler.getBoundingClientRect().height > originalHeight);
  at('down', 9, {}, 6);
  at('up', 9, {}, 6);
  ok('clicking a label seeks to its marker', a.transport.position() === 8);
  at('down', 10, {}, 6);
  at('up', 16, {}, 6);
  ok('marker drag preserves the grab offset and leaves the playhead', s.project.markers[0].step === 14 && a.transport.position() === 8);
  s.undo();
  ok('one undo restores the marker', s.project.markers[0].step === 8);
  at('down', 20, { button: 2 });
  at('up', 20, { button: 2 });
  const remove = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent.includes('Delete time'));
  ok('a stationary right-click opens time commands', !!remove);
  s.resetToDefault();
  s.project.loop = { start: 8, end: 16 };
  remove.click();
  ok('a stale time menu cannot edit the new song', loop() === '8,16' && !s.dirty);
  at('down', 12, shift);
  s.resetToDefault();
  at('up', 20, shift);
  ok('an old range gesture cannot touch a new song', !s.project.loop && !s.dirty);
  await settle();
  const frame = a.wm.get('playlist').el;
  const toolbar = q('.pr-toolbar');
  let fits = true;
  for (const width of [560, 640, 696, 730, 805, 1024, 1124]) {
    frame.style.setProperty('width', width + 'px', 'important');
    for (let i = 0; i < 2; i++) {
      if (toolbar.scrollWidth > toolbar.clientWidth + 1) fits = false;
      q('.pl-picker-toggle').click();
    }
  }
  ok('toolbar fits from the smallest panel through labeled tools with or without the picker', fits);
  return log.join('\n');
})()
