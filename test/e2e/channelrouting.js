(async () => {
  const a = window.openstudio, s = a.store;
  const q = (query) => document.querySelector(query);
  const all = (query) => [...document.querySelectorAll(query)];
  const log = [];
  const ok = (name, result, detail = '') => log.push((result ? 'ok ' : 'FAIL ') + name + (result ? '' : ' ' + detail));
  const event = (el, name, init = {}) => el.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, ...init }));
  const key = (el, key, opts = {}) => el.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true, ...opts,
  }));
  const selected = () => all('.cr-row.chosen').map((row) => row.dataset.ch).join(',');
  const row = (i, selector = '.cr-name') => q('.cr-row[data-ch="' + i + '"] ' + selector);
  const rack = a.wm.get('rack'), grid = q('.cr-rows');
  const ctrl = { ctrlKey: true }, shift = { shiftKey: true };
  const routes = () => s.project.channels.map((c) => c.mixer).join(',');
  rack.show();
  grid.focus();
  key(grid, 'ArrowDown', shift);
  key(grid, 'ArrowDown', shift);
  ok('Shift and arrows extend from a stable anchor', selected() === '1,2,3' && s.selectedChannel.id === 3);
  event(row(2), 'click', ctrl);
  ok('Ctrl-click removes one member without dropping the rest', selected() === '1,3' && q('.cr-selection').textContent === '2 selected');
  event(row(4), 'click', ctrl);
  ok('Ctrl-click adds a new active channel without dirtying the project', selected() === '1,3,4' && !s.dirty && s.selectedChannel.id === 4);
  event(row(1), 'click');
  const sweep = (from, to, kind = 'pointerup', button = 0) => {
    const first = row(from, '.cr-selector');
    const original = first.setPointerCapture;
    first.setPointerCapture = () => {};
    for (const [type, id] of [['pointerdown', from], ['pointermove', to], [kind, to]]) {
      const r = row(id, '.cr-selector').getBoundingClientRect();
      first.dispatchEvent(new PointerEvent(type, { pointerId: 2, bubbles: true, cancelable: true, button, buttons: button === 2 ? 2 : 1,
        clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
    }
    first.setPointerCapture = original;
  };
  sweep(1, 4);
  ok('fast selection sweep fills missed rows', selected() === '1,2,3,4' && q('.cr-row.selected').dataset.ch === '4', selected());
  sweep(2, 3, 'pointerup', 2);
  ok('a reverse selection brush toggles a range', selected() === '1,4', selected());
  sweep(2, 4, 'pointercancel');
  ok('cancelled selection restores both the group and its active member', selected() === '1,4' && s.selectedChannel.id === 4);
  event(row(3, '.cr-selector'), 'dblclick');
  ok('double-click selects all', selected() === '1,2,3,4');
  key(grid, 'Escape');
  ok('Escape keeps just the active channel', selected() === '4');
  event(row(2), 'click');
  event(row(3), 'click', shift);
  key(grid, 'ArrowDown', { altKey: true });
  ok('a contiguous selection moves without rearranging notes or outputs',
    selected() === '2,3' && s.project.channels.map((ch) => ch.id).join() === '1,4,2,3' && routes() === '1,4,2,3');
  s.undo();
  ok('a history restore preserves temporary groups', selected() === '2,3' && routes() === '1,2,3,4');
  s.toggleStep(s.currentPattern, 2, 1, true);
  s.toggleStep(s.currentPattern, 3, 7, true);
  key(grid, 'x', ctrl);
  ok('cut removes both lanes', !s.currentPattern.notes[2] && !s.currentPattern.notes[3]);
  event(row(1), 'click');
  event(row(4), 'click', ctrl);
  key(grid, 'v', ctrl);
  ok('paste maps rows in rack order', s.currentPattern.notes[1]?.[0].s === 1 && s.currentPattern.notes[4]?.[0].s === 7);
  const oldMode = s.project.mode;
  key(grid, 'l', ctrl);
  ok('Ctrl+L in the rack picks different free inserts', routes() === '5,2,3,6' && s.project.mode === oldMode && s.project.selected.mixer === 5);
  const mixer = a.wm.get('mixer');
  mixer.show();
  const target = (i) => q('.mx-strip[data-track="' + i + '"] .mx-name');
  event(target(8), 'click');
  const start = s.undoStack.length;
  key(target(8), 'L', { ...ctrl, ...shift });
  ok('Ctrl+Shift+L in the mixer preserves rack order', routes() === '8,2,3,9' && s.undoStack.length === start + 1);
  key(target(8), 'l', ctrl);
  ok('Ctrl+L sends all selected rows to one destination', routes() === '8,2,3,8' && s.project.mode === oldMode);
  key(grid, 'a', ctrl);
  key(target(8), 'l', { altKey: true });
  ok('Alt+L finds only the channels feeding this insert', selected() === '1,4' && document.activeElement === q('.cr-scroll'));
  s.resetToDefault();
  ok('a new session discards its predecessor’s group', selected() === '1' && q('.cr-selection').textContent === 'Channel');
  return log.join('\n');
})()
