// Exercise the actual WebKit accessibility attributes, focus changes and editor actions.
(async () => {
  const a = window.openstudio, store = a.store, log = [];
  const ok = (name, match) => log.push((match ? 'ok ' : 'FAIL ') + name);
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const win = a.wm.get('playlist');
  win.show();
  const root = win.body.querySelector('.pr-root'), grid = root.querySelector('.pr-scroller');
  const key = (key, options) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...options,
  }));
  const list = () => store.project.playlist.clips;
  const active = () => document.getElementById(grid.getAttribute('aria-activedescendant'));
  const name = () => active()?.getAttribute('aria-label') ?? '';
  const placement = (selector) => document.querySelector('.pl-placement ' + selector);
  const fill = (name, value) => {
    const input = placement('[name=' + name + ']');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const shift = { shiftKey: true };
  const focus = () => grid.focus({ preventScroll: true });
  store.resetToDefault();
  a.ui.snap = 'step';
  focus();
  await settle();
  ok('the empty clip list is keyboard focusable', grid === document.activeElement && grid.getAttribute('role') === 'listbox' &&
    !active() && win.el.querySelector('.pl-status').textContent.includes('No clips'));
  ok('the list exposes its instructions without a second blank option',
    document.getElementById(grid.getAttribute('aria-describedby'))?.textContent.includes('Space selects') &&
    grid.querySelector('.pr-spacer').getAttribute('aria-hidden') === 'true');
  key('Insert');
  await settle();
  fill('start', '1:17');
  ok('an invalid bar position disables placement', placement('.primary').disabled);
  fill('start', '2:1.5');
  fill('length', '5.25');
  fill('track', '124');
  fill('offset', '1.625');
  placement('.primary').click();
  await settle();
  const [one] = list();
  ok('place a pattern precisely without a mouse', one?.start === 16.5 && one.track === 124 && one.offset === 1.625 &&
    one.len === 5.25 && store.undoStack.length === 1);
  ok('the cursor follows the new clip onto the last track', grid === document.activeElement && name().includes('Track 125') &&
    name().includes('bar 2, step 1.5') && grid.scrollTop > 0 && active()?.getAttribute('aria-selected') === 'true');
  key('F2');
  await settle();
  fill('track', '0');
  placement('[name=mute]').click();
  placement('.primary').click();
  await settle();
  ok('a changed track and mute state are announced', name().includes('Track 1,') && name().includes('muted') && one.track === 0 && grid.scrollTop === 0);
  store.undo();
  await settle();
  ok('history restores focus by clip id', active()?.id === 'pl-clip-' + one.id && grid.scrollTop > 0 && !name().includes('muted'));
  store.resetToDefault();
  const s = store.project, pat = store.currentPattern.id;
  const add = (start, track) => store.addClip({ pat, start, track, len: 8 });
  const first = add(0, 0), second = add(0, 0), third = add(2, 6);
  const far = add(1100, 2);
  first.group = second.group = 'g100';
  s.playlist.tracks[6].name = 'Percussion';
  store.emit('playlist');
  focus();
  await settle();
  ok('the option describes grouped clips and total count', name().includes('grouped') &&
    active().getAttribute('aria-setsize') === '4' && active().getAttribute('aria-posinset') === '1');
  key('ArrowRight');
  await settle();
  ok('coincident clips have separately reachable identities', active()?.id === 'pl-clip-' + second.id);
  key(' ');
  await settle();
  ok('Space selects a group without starting playback', !a.transport.playing && root.querySelector('.pl-selection').textContent === '2 clips selected');
  key('ArrowRight', shift);
  key('ArrowDown', shift);
  await settle();
  ok('nudge keeps the whole group together and visible', [first, second].every((c) => c.start === 1 && c.track === 1) &&
    active()?.id === 'pl-clip-' + second.id);
  key('ArrowDown');
  await settle();
  ok('nearest used lane and far clip are revealed', active()?.id === 'pl-clip-' + far.id && grid.scrollLeft > 0);
  key('ArrowDown');
  await settle();
  ok('named lane and number are both exposed', name().includes('Track 7, Percussion') && active()?.id === 'pl-clip-' + third.id && !grid.scrollLeft);
  key('F10', shift);
  await settle();
  ok('the keyboard menu shares source and placement commands', document.querySelector('.menu')?.textContent.includes('Clip placement'));
  key('Escape');
  await settle();
  ok('closing the menu returns to clip navigation', document.activeElement === grid);
  ok('opening a different clip menu targets that clip', active()?.getAttribute('aria-selected') === 'true' &&
    root.querySelector('.pl-selection').textContent === '1 clip selected');
  key('d', { ctrlKey: true, code: 'KeyD' });
  key('Home');
  key(' ');
  key(' ', shift);
  await settle();
  ok('Shift and Space can isolate a single group member', active()?.getAttribute('aria-selected') === 'false' &&
    root.querySelector('.pl-selection').textContent === '1 clip selected');
  key('End');
  key('Delete');
  key('Delete', { repeat: true });
  await settle();
  ok('Delete only removes the intended clip once', list().length === 3 && !list().includes(far) && active()?.id === 'pl-clip-' + third.id);
  const old = store.snapshot();
  key('Insert');
  await settle();
  ok('Insert follows the focused clip', placement('[name=start]').value === '1:11' && placement('[name=track]').value === '6');
  key('Escape');
  await settle();
  ok('cancel leaves the project alone', store.snapshot() === old);
  key('F2');
  await settle();
  fill('length', 12);
  third.start++;
  placement('.primary').click();
  ok('a competing edit prevents a stale placement', !!placement('.invalid') && third.len === 8);
  key('Escape');
  await settle();
  key('Escape');
  await settle();
  ok('Escape exits navigation so Space controls the transport again', document.activeElement === root && !active());
  key('a', { ctrlKey: true, code: 'KeyA' });
  key('ArrowRight', shift);
  await settle();
  ok('Shift nudges all selected clips outside navigation mode', first.start === 2 && second.start === 2 && third.start === 4);
  root.querySelector('[data-track="0"] .pl-track-title').focus();
  key('ArrowDown', { ctrlKey: true });
  await settle();
  const caption = () => root.querySelector('.pl-selection').textContent;
  ok('Ctrl and arrows move track selection through the headers', document.activeElement.closest('.pl-head')?.dataset.track === '1' &&
    caption() === '2 clips selected');
  for (let i = 1; i < 6; ++i) key('ArrowDown', { ctrlKey: true, altKey: true });
  await settle();
  ok('adding Alt extends the selection over empty lanes', caption() === '3 clips selected');
  store.project.playlist.clips = list().filter((c) => c !== third);
  store.emit('playlist');
  await settle();
  ok('external deletion removes stale clip ids from selection', caption() === '2 clips selected');
  const r = grid.getBoundingClientRect();
  const px = root.querySelector('.pr-spacer').getBoundingClientRect().width / (96 * 16);
  const row = root.querySelector('.pl-head').offsetHeight;
  grid.scrollTop = grid.scrollLeft = 0;
  grid.dispatchEvent(new WheelEvent('wheel', { shiftKey: true, altKey: true, bubbles: true, cancelable: true,
    clientX: r.left + px * 4, clientY: r.top + row * 1.5, deltaY: -10 }));
  ok('fine wheel nudge retains the selected group and track height', first.start === 2.0625 && second.start === 2.0625 &&
    root.querySelector('.pl-head').offsetHeight === row);
  return log.join('\n');
})()
