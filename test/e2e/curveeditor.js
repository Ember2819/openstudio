// Pointer commits, keyboard edits and concurrent MCP changes in the desktop WebView.
(async () => {
  const a = window.openstudio, { store: s } = a, log = [];
  const ok = (what, value) => log.push((value ? 'ok ' : 'FAIL ') + what);
  const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const win = a.wm.get('automation'), q = (css) => win.body.querySelector(css);
  const { runTool } = await import('./src/agent/index.js');
  const { curveGrid } = await import('./src/ui/automationplot.js');
  const { curveAt } = await import('./src/automationcurve.js');
  const { showAutomationMenu } = await import('./src/ui/knob.js');
  const { closeMenus } = await import('./src/ui/menu.js');
  const target = { kind: 'channel', id: s.selectedChannel.id, param: 'vol' };
  a.ui.snap = 'step';
  a.emit('snap');
  const { autoId: id } = a.actions.createAutomation(target);
  const auto = () => s.automation(id);
  const points = () => auto().points;
  const grid = q('.ae-wrap'), canvas = q('.ae-canvas');
  const context = canvas.getContext('2d');
  const field = (name) => q('[name=' + name + ']');
  const active = () => document.getElementById(grid.getAttribute('aria-activedescendant'));
  const key = (key, extra) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true, ...extra,
  }));
  const type = (name, value, escape = false) => {
    field(name).focus();
    field(name).value = String(value);
    key(escape ? 'Escape' : 'Enter');
  };
  const menu = (label) => [...document.querySelectorAll('.menu-item')].find((el) => el.querySelector('.m-label')?.textContent === label);
  const metrics = () => curveGrid(a, context, auto(), null, grid.clientWidth, grid.clientHeight);
  let scale;
  const pointer = (type, x, y, extra) => {
    const r = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent('pointer' + type, {
      bubbles: true, cancelable: true, pointerId: 125, pointerType: 'mouse',
      clientX: r.left + scale.x(x), clientY: r.top + scale.y(y), ...extra,
    }));
  };
  const right = { button: 2 };
  const split = { button: 2, shiftKey: true };
  const ctrl = { ctrlKey: true };
  const shift = { shiftKey: true };
  const close = (x, y) => Math.abs(x - y) < 1e-5;
  await tick();
  scale = metrics();
  ok('open focuses the accessible point list with its first point selected', document.activeElement === grid &&
    grid.getAttribute('role') === 'listbox' && active()?.getAttribute('aria-posinset') === '1' && active().getAttribute('aria-selected') === 'true');
  ok('channel unity reads 100 percent', field('level').valueAsNumber === 100 && q('.ae-unit').textContent === 'Vol %');
  type('level', 50);
  ok('typing 50 percent sets half the channel fader position at unity', close(points()[0].y, 0.39));
  type('level', 90, true);
  ok('Escape discards typed changes', close(points()[0].y, 0.39) && field('level').valueAsNumber === 50);
  q('.ae-unit').click();
  type('level', 0.15);
  key('End');
  type('level', 0.85);
  ok('normalized entry and keyboard navigation reach both endpoints', close(points()[0].y, 0.15) && close(points()[1].y, 0.85));
  q('.ae-shape').click();
  menu('Smooth').click();
  type('parameter', 22);
  ok('the right point controls its incoming curve', points()[0].curve === 'smooth' && points()[0].tension === 0.22);
  const before = points(), count = s.undoStack.length;
  pointer('down', 5.1, 0.94, split);
  pointer('up', 5.1, 0.94, split);
  ok('Shift and a right-click split on the curve independent of pointer height', points().length === 3 && points()[1].x === 5 &&
    [0, 3.14, 5, 8.25, 12, 16].every((x) => close(curveAt(before, x), curveAt(points(), x))));
  const pt = points()[1];
  pointer('down', 5, pt.y);
  pointer('move', 7, pt.y - 0.1);
  ok('dragging previews the new time without touching project history', points()[1] === pt && pt.x === 5 &&
    field('position').value === '1:8' && s.undoStack.length === count + 1);
  key('Escape');
  pointer('up', 8, pt.y);
  ok('cancelled gestures preserve the point and the history', points()[1] === pt && s.undoStack.length === count + 1);
  pointer('down', 5, pt.y);
  pointer('move', 7, pt.y - 0.1);
  pointer('up', 8, pt.y + 0.2, shift);
  ok('release position wins and Shift locks level in one undo step', points()[1].x === 8 && points()[1].y === pt.y &&
    s.undoStack.length === count + 2);
  pointer('down', 8, pt.y);
  pointer('up', 12, pt.y + 0.15, ctrl);
  ok('Ctrl locks time and changing a level releases the adjacent trim windows', points()[1].x === 8 && points()[1].y > pt.y &&
    !points()[0].window && !points()[1].window);
  const mid = curveAt(points(), 4);
  pointer('down', 4, mid);
  pointer('up', 4, mid + 0.1);
  ok('the diamond handle bends the selected segment', points()[0].tension > 0.22 && points().length === 3);
  pointer('down', 4, curveAt(points(), 4), right);
  pointer('up', 4, curveAt(points(), 4), right);
  ok('right-click resets a bend', !points()[0].tension && points()[0].curve === 'smooth');
  q('.ae-slide').click();
  pointer('down', 8, points()[1].y);
  pointer('up', 11, points()[1].y, shift);
  ok('slide moves the later points and the full clip end', points()[1].x === 11 && points()[2].x === 19 &&
    auto().len === 19 && s.project.playlist.clips[0].len === 19);
  s.undo();
  q('.ae-slide').click();
  q('.ae-graph').click();
  pointer('down', 2, 0.25, shift);
  pointer('up', 13, 0.75, shift);
  ok('a fast step stroke fills every skipped position', points().length === 14 && points().slice(1, -1).every((p, i) => p.x === i + 2 && p.curve === 'hold'));
  s.undo();
  ok('undo removes the whole stroke', points().length === 3);
  q('.ae-pencil').click();
  key('Home');
  key('Insert');
  key('ArrowRight', shift);
  ok('Insert splits the next segment and Shift+Right moves it by one grid line', points().length === 4 && points()[1].x === 5);
  key('Delete');
  ok('Delete removes only the selected point', points().length === 3 && points()[1].x === 8);
  key('Home');
  key('c', ctrl);
  key('End');
  key('v', ctrl);
  ok('copy and paste transfer a level between points', points()[0].y === points()[2].y);
  s.undo();
  q('.ae-length-mode').click();
  menu('Stretch to fit').click();
  type('length', 24);
  ok('stretch scales both points and placements', points()[1].x === 12 && auto().len === 24 && s.project.playlist.clips[0].len === 24);
  q('.ae-length-mode').click();
  menu('Trim or extend').click();
  const atCut = curveAt(points(), 20);
  type('length', 20);
  ok('trim keeps the interior timing and the value under the cut', auto().len === 20 && points()[1].x === 12 && points()[2].y === atCut);
  key('Home');
  key('ArrowRight');
  type('position', '1:6.25');
  ok('type a precise musical time without snapping', points()[1].x === 5.25);
  type('position', '1:18');
  ok('reject a position outside the bar', points()[1].x === 5.25 && field('position').value === '1:6.25');
  scale = metrics();
  pointer('down', 3, 0.1);
  pointer('move', 4, 0.3);
  const result = await runTool(a, 'edit_automation', { id, action: 'set', indices: [1], value: 0.28, curve: 'wave', cycles: 9 });
  pointer('up', 5, 0.4);
  await tick();
  ok('an external edit during a drag keeps the new curve and discards the stale preview', result.ok &&
    points().length === 3 && points()[1].y === 0.28 && points()[1].cycles === 9);
  grid.focus();
  key('End');
  ok('automation editor reflects MCP changes immediately', q('.ae-shape').textContent === 'Wave' && field('parameter').value === '9');
  const oldEnd = points()[2].y;
  pointer('down', 20, oldEnd);
  pointer('move', 14, 0.7);
  pointer('cancel', 14, 0.7);
  ok('cancelled pointer cannot shorten the clip', auto().len === 20 && points()[2].y === oldEnd);
  key('Home');
  key('ArrowRight', ctrl);
  key('ArrowUp');
  ok('an extended selection moves together vertically', close(points()[0].y, 0.16) && close(points()[1].y, 0.29) && points()[2].y === oldEnd);
  s.undo();
  grid.focus();
  key('+');
  ok('keyboard zoom enables Fit', !q('.ae-fit').disabled);
  key('0', ctrl);
  ok('keyboard fit restores the whole curve', q('.ae-fit').disabled);
  const clip = s.project.playlist.clips[0];
  Object.assign(clip, { start: 32, offset: 4, len: 8 });
  s.emit('playlist');
  scale = metrics();
  const r = canvas.getBoundingClientRect();
  canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + scale.x(8), clientY: r.top + 8 }));
  await tick();
  ok('ruler seeks through the current trimmed source offset', a.transport.mode === 'song' && a.transport.startStep === 36 && !q('.ae-playhead').hidden);
  showAutomationMenu(new MouseEvent('contextmenu'), target);
  ok('existing automation is discoverable from the source control', !!menu('Edit automation…'));
  closeMenus();
  grid.focus();
  key('F10', shift);
  ok('keyboard point menu opens over the curve', !!menu('Delete selection'));
  const connected = s.automation(id);
  await runTool(a, 'remove_automation', { id });
  await tick();
  ok('removing a source closes the editor', !win.visible && !auto() && !menu('Delete selection'));
  s.undo();
  a.actions.openAutomation(id);
  await tick();
  const saved = s.serialize();
  s.load(saved);
  ok('a replacement project closes the old source even if an id is reused', s.automation(id) && s.automation(id) !== connected && !win.visible);
  {
    s.resetToDefault();
    const playlist = a.wm.get('playlist');
    playlist.show();
    const find = (sel) => playlist.body.querySelector(sel);
    const scroller = find('.pr-scroller');
    scroller.setPointerCapture = () => {};
    const note = s.addAutomation({ name: 'Sweep', target: { kind: 'mixer', track: 1, param: 'pan' }, len: 32, value: 0.5 });
    note.points = [{ x: 0, y: 0.25 }, { x: 12, y: 0.5 }, { x: 24, y: 0.75 }, { x: 32, y: 0.25 }];
    const clip = { type: 'auto', autoId: note.id, start: 5, len: 20, track: 0, offset: 6 };
    const first = s.addClip(clip), second = s.addClip({ ...clip, start: 29, track: 1 });
    s.emit('playlist');
    find('[data-tool=draw]').click();
    await tick();
    const list = () => s.project.playlist.clips;
    const source = (i = 0) => s.automation(list()[i].autoId);
    const px = () => find('.pr-spacer').getBoundingClientRect().width / (96 * 16);
    const lane = () => find('.pl-head').offsetHeight;
    const point = (type, step, y, options = {}, track = 0) => {
      const r = scroller.getBoundingClientRect();
      scroller.dispatchEvent(new PointerEvent('pointer' + type, { bubbles: true, cancelable: true,
        pointerId: 55, button: 0, clientX: r.left + step * px() - scroller.scrollLeft,
        clientY: r.top + lane() * track + (y == null ? 9 : 23 + (lane() - 28) * (1 - y)) - scroller.scrollTop, ...options }));
    };
    const prior = s.snapshot();
    point('down', 11, 0.5);
    point('move', 12, 0.6);
    ok('playlist previews a point drag without writing the shared curve', s.snapshot() === prior);
    point('up', 13, 0.75, shift);
    ok('a trimmed placement edits the correct shared point in source time', source(0) === source(1) && source().points[1].x === 14 &&
      source().points[1].y === 0.5 && first.start === 5 && second.offset === 6);
    s.undo();
    ok('the inline edit is one undo step', s.snapshot() === prior);
    point('down', 17, 0.625);
    point('up', 17, 0.625, { clientY: scroller.getBoundingClientRect().top + 3 });
    ok('playlist midpoint bends the curve without moving the clip', source().points[1].tension > 0 && list()[0].start === 5);
    const before = source().points;
    point('down', 14, 0.1, split);
    point('up', 14, 0.1, split);
    ok('right-click split keeps both halves intact', source().points.length === 5 && source().points[2].x === 15 &&
      [13, 14.1, 15, 19].every((t) => close(curveAt(source().points, t), curveAt(before, t))));
    point('down', 14, source().points[2].y, right);
    menu('Edit point…')?.click();
    await tick();
    ok('a point menu opens the full editor on that point', win.visible && active()?.getAttribute('aria-posinset') === '3');
    win.hide();
    closeMenus();
    point('down', 12, null, right);
    menu('Make unique')?.click();
    await tick();
    ok('make unique opens the copied curve with independent points', win.visible && source() !== source(1) &&
      source().points[1] !== source(1).points[1] && source().name === 'Sweep #2');
    win.hide();
    find('[data-tool=paint]').click();
    point('down', 21, 0.9);
    point('up', 10, 0.25);
    ok('reverse step stroke edits only the independent source', source().points.filter((p) => p.x >= 11 && p.x <= 22).length === 12 &&
      source(1).points.length === 5 && list().length === 2);
    const painted = s.snapshot();
    point('down', 10, 0.7);
    point('move', 21, 0.8);
    point('cancel', 22, 0.7);
    ok('pointer cancellation discards a playlist step stroke', s.snapshot() === painted);
    point('down', 10, 0.7);
    point('move', 21, 0.8);
    const remote = await runTool(a, 'edit_automation', { id: source().id, action: 'flatten', value: 0.6 });
    point('up', 22, 0.7);
    ok('a newer MCP curve invalidates a playlist drag', remote.ok && source().points.length === 2 && source().points[0].y === 0.8);
    find('[data-tool=delete]').click();
    point('down', 17, 0.5);
    point('up', 17, 0.5);
    ok('the Delete tool removes the clip instead of editing its points', list().length === 1 && list()[0].id === second.id);
  }
  return log.join('\n');
})()
