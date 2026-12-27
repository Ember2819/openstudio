// The property editor must leave unrelated chord voices and imported timing alone.
(async () => {
  const a = window.openstudio, store = a.store, piano = a.wm.get('piano');
  const log = [];
  const ok = (name, value) => log.push(`${value ? 'ok' : 'FAIL'} ${name}`);
  const settle = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const q = (s) => document.querySelector(s), root = piano.el.querySelector('.pr-root');
  const grid = root.querySelector('.pr-scroller'), spacer = root.querySelector('.pr-spacer');
  const key = (el, key, props = {}) => el.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true, ...props,
  }));
  const list = () => store.currentPattern.notes[store.selectedChannel.id] || [];
  const dialog = () => q('.note-properties');
  const field = (key) => dialog()?.querySelector(`[name="${key}"]`);
  const submit = () => dialog()?.querySelector('.btn.primary').click();
  const open = (n) => {
    const r = grid.getBoundingClientRect();
    const px = spacer.getBoundingClientRect().width / (store.patternSteps(store.currentPattern) + 2 * store.barSteps);
    const row = spacer.getBoundingClientRect().height / 128;
    grid.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: r.left + n.s * px + 2 - grid.scrollLeft,
      clientY: r.top + (127.5 - n.p) * row - grid.scrollTop,
    }));
  };
  store.project.timeSig = [6, 8];
  const short = { s: 1 / 24, l: 1 / 24, p: 60, v: 1 / 127, pan: -0.5 };
  const long = { s: 1 / 24, l: 8, p: 63, v: 0.9 };
  store.currentPattern.notes[store.selectedChannel.id] = [short, long];
  store.emit('notes');
  piano.show();
  // Wait for the real opening and maximize transitions before measuring.
  await settle();
  await Promise.all(piano.el.getAnimations().map((animation) => animation.finished.catch(() => {})));
  await settle();
  const before = store.snapshot();
  open(short);
  ok('double-click opens properties on the one-tick note with one-based position', field('p')?.value === '60' &&
    field('step').value === '1.041667' && field('v').value === '0.787');
  if (!dialog()) return log.join('\n');
  field('pan').value = '75';
  q('.np-listen').click();
  ok('audition leaves the original data and undo stack intact', before === store.snapshot() && store.undoStack.length === 0);
  key(field('pan'), 'Escape');
  await settle();
  ok('Escape discards the draft and returns focus to the roll', before === store.snapshot() && !dialog() && document.activeElement === root);
  open(short);
  field('length').value = '';
  submit();
  ok('blank length is corrected in place', field('length')?.getAttribute('aria-invalid') === 'true' && store.undoStack.length === 0);
  key(field('length'), 'Escape');
  await settle();
  open(short);
  field('pan').value = '0';
  field('mx').value = '-21.5';
  field('sl').click();
  submit();
  await settle();
  ok('Apply preserves ticks and low velocity, removes zero pan and edits only one voice',
    short.s === 1 / 24 && short.l === 1 / 24 && short.v === 1 / 127 && !('pan' in short) && short.mx === -0.215 &&
    short.sl && list()[1] === long && long.mx == null && store.undoStack.length === 1);
  key(root, 'Enter');
  submit();
  await settle();
  ok('re-applying unchanged properties does not cost an undo', !dialog() && store.undoStack.length === 1);
  store.undo();
  ok('all note properties undo together', store.snapshot() === before);
  key(root, 'Insert');
  field('bar').value = '3';
  field('step').value = '12.5';
  field('length').value = '0.25';
  field('p').value = '127';
  field('m').click();
  submit();
  await settle();
  const created = list().at(-1);
  ok('Insert reaches the top pitch and measures compound bars in steps', created.s === 35.5 && created.p === 127 &&
    created.l === 0.25 && created.m && store.currentPattern.bars === 3);
  key(root, 'Enter');
  field('fine').value = '31';
  created.p = 126;
  store.emit('notes');
  submit();
  await settle();
  ok('a concurrent update cannot be overwritten from the dialog', created.p === 126 && created.fine == null && store.undoStack.length === 1);
  store.emit('notes');
  key(root, 'd', { ctrlKey: true });
  grid.focus({ preventScroll: true });
  await settle();
  const active = () => document.getElementById(grid.getAttribute('aria-activedescendant'));
  const name = () => active()?.getAttribute('aria-label') || '';
  ok('Tab to the virtual note list focuses the earliest pitch', name().startsWith('C5, bar 1') && active().getAttribute('aria-setsize') === '3');
  key(grid, ' ');
  key(grid, 'ArrowUp');
  await settle();
  ok('the keyboard cursor moves up through a chord without starting transport', !a.transport.playing && name().startsWith('D#5,') &&
    active()?.getAttribute('aria-selected') === 'false');
  key(grid, ' ');
  key(grid, 'End');
  await settle();
  const bounds = active()?.getBoundingClientRect();
  const area = grid.getBoundingClientRect();
  ok('End scrolls to the last voice and leaves the selected chord intact', name().startsWith('F#10, bar 3') &&
    bounds?.top >= area.top && bounds.left >= area.left && bounds.left < area.right && piano.el.querySelector('.pr-status').textContent.includes('2 selected'));
  key(grid, 'ArrowLeft');
  key(grid, 'Enter');
  ok('Enter on the cursor opens only the focused voice', field('p')?.value === '63');
  key(field('step'), 'Escape');
  await settle();
  key(grid, 'Insert');
  ok('Insert continues from the focused note’s end', field('step')?.value === '9.041667' && field('length').value === '8');
  key(field('step'), 'Escape');
  await settle();
  key(grid, 'Delete');
  await settle();
  ok('Delete removes both selected voices and retains a valid cursor', list().length === 1 && list()[0].p === 126 &&
    name().startsWith('F#10,') && active().getAttribute('aria-posinset') === '1');
  key(grid, 'Delete');
  await settle();
  ok('empty roll clears the prior cursor', list().length === 0 && !grid.hasAttribute('aria-activedescendant'));
  key(grid, 'Enter');
  ok('Enter can add a note to an empty channel', !!field('p'));
  key(field('step'), 'Escape');
  await settle();
  store.undo();
  await settle();
  ok('undo restores keyboard focus on the restored note', active() && name().startsWith('F#10,') && document.activeElement === grid);
  store.undo();
  await settle();
  key(grid, 'Delete');
  key(grid, 'Delete');
  ok('two rapid Deletes act on successive notes before another paint', list().length === 1 && list()[0].p === 126);
  key(grid, 'Escape');
  ok('Escape leaves the note list and restores playback keys', document.activeElement === root);
  // Transform dialogs work on a preview until the user accepts it.
  store.resetToDefault();
  a.ui.snap = 'step';
  store.currentPattern.notes[store.selectedChannel.id] = [
    { s: 0.25, p: 60, l: 4, v: 0.9 }, { s: 0.25, p: 64, l: 4, v: 0.6 },
  ];
  store.emit('notes');
  const original = store.snapshot();
  const preview = () => q('.pr-preview canvas');
  const set = (name, v) => {
    const field = q(`.modal [name="${name}"]`);
    field.value = String(v);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const apply = () => q('.modal .btn.primary');
  const go = (name) => [...document.querySelectorAll('.menu .m-label')].find((el) => el.textContent === name).click();
  key(root, 'q', { altKey: true });
  ok('Alt+Q previews the current phrase without a history entry', preview()?.width > 0 &&
    !preview().hidden && store.undoStack.length === 0 && store.snapshot() === original);
  if (!preview()) return log.join('\n');
  const full = preview().toDataURL();
  set('strength', 50);
  ok('strength changes the drawn result without changing the project', full !== preview().toDataURL() && store.snapshot() === original);
  apply().click();
  await settle();
  ok('Apply writes only the previewed start times', list().every((n) => n.s === 0.125 && n.l === 4) && store.undoStack.length === 1);
  store.undo();
  key(root, 'k', { altKey: true });
  set('lo', 77);
  ok('a narrow pitch range disables Apply with a visible reason', apply().disabled && preview().hidden &&
    q('.pr-preview [role="status"]').textContent.includes('12 keys'));
  set('hi', 88);
  ok('fixing the range brings the preview back', !apply().disabled && !preview().hidden);
  key(document.activeElement, 'Escape');
  await settle();
  ok('cancelling leaves the original intact', store.snapshot() === original && !preview());
  key(root, 'a', { altKey: true });
  set('pattern', 'random');
  set('seed', 42);
  set('rate', 0.5);
  ok('the arpeggio count reflects the new rate', q('.pr-preview [role="status"]').textContent === '2 → 8 notes');
  apply().click();
  await settle();
  const take = store.snapshot();
  store.undo();
  key(root, 'a', { altKey: true });
  set('seed', 42);
  apply().click();
  await settle();
  ok('the same arpeggio seed and settings give exactly the same take', take === store.snapshot() && list().length === 8);
  store.undo();
  q('.pr-toolbar [data-hint^="Piano roll tools"]').click();
  go('Timing');
  go('Humanize…');
  set('pan', 10);
  set('seed', 42);
  apply().click();
  await settle();
  ok('the timing menu exposes seeded humanization with panning', list().every((n) => Math.abs(n.pan) <= 0.1) && store.undoStack.length === 1);
  store.undo();
  key(root, 'u', { altKey: true });
  store.selectChannel(store.project.channels[1].id);
  const switched = store.snapshot();
  apply().click();
  await settle();
  ok('changing channels invalidates a pending chop', store.snapshot() === switched && store.undoStack.length === 0 && !preview());
  store.selectChannel(store.project.channels[0].id);
  key(root, 'q', { shiftKey: true });
  key(root, 'ArrowLeft', { ctrlKey: true, shiftKey: true });
  key(root, 'D', { shiftKey: true });
  ok('quick timing shortcuts move the start across the bar and shorten each gate', list().every((n) => n.s === 15 && n.l === 1) && store.undoStack.length === 3);
  key(root, 'ArrowUp', { shiftKey: true });
  key(root, 'ArrowDown', { ctrlKey: true });
  ok('Shift transposes by semitone and Ctrl by octave', list()[0].p === 49 && list()[1].p === 53);
  return log.join('\n');
})()
