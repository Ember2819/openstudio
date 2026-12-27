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
  return log.join('\n');
})()
