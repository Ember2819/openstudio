// Real WebKit interactions across the rack, step sequencer and piano roll.
(async () => {
  const a = window.openstudio, store = a.store, log = [];
  const ok = (name, condition) => log.push(`${condition ? 'ok' : 'FAIL'} ${name}`);
  const q = (selector) => document.querySelector(selector);
  const wait = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
  const pointer = (el, type, init = {}) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(type, {
      pointerId: 12, bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
      button: 0, buttons: type === 'pointerup' ? 0 : 1, ...init,
    }));
  };
  const viewOption = (label) => {
    q('.cr-options').click();
    [...document.querySelectorAll('.menu-item')].find((el) => el.textContent.includes(label)).click();
  };

  a.actions.loadDemo();
  const [drums, , chords] = store.project.patterns;
  const [kick, , hat, , , keys] = store.project.channels;
  const row = (ch) => q(`.cr-row[data-ch="${ch.id}"]`);
  const pad = (ch, step) => row(ch).querySelector(`.cr-pad[data-step="${step}"]`);
  ok('swing does not force a drum row into piano roll view', !q('.cr-preview:not([hidden])') && row(hat).querySelectorAll('.cr-pad.on').length === 8);
  store.selectPattern(chords.id);
  await wait();
  const preview = q('.cr-preview:not([hidden])');
  const notes = JSON.stringify(chords.notes);
  ok('chords open in preview without editable pads underneath', preview && preview === row(keys).querySelector('.cr-preview') &&
    preview.firstChild.width > 100 && getComputedStyle(pad(keys, 0)).visibility === 'hidden');
  if (preview) {
    const r = preview.getBoundingClientRect();
    preview.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: r.left + r.width * 0.8, clientY: r.bottom - 2, bubbles: true }));
    await wait();
    const scroller = q('.pr-scroller[aria-label="Piano roll notes"]');
    const centerPitch = 127.5 - (scroller.scrollTop + scroller.clientHeight / 2) / 16;
    ok('preview opens the correct voice without changing the chord', a.wm.get('piano').visible && store.selectedChannel === keys &&
      Math.abs(centerPitch - 55) < 1 && JSON.stringify(chords.notes) === notes);
    a.wm.get('piano').hide();
  }
  viewOption('Step buttons');
  ok('rack view can expose all step buttons', !q('.cr-preview:not([hidden])') && pad(keys, 0).offsetWidth);
  viewOption('Automatic');
  store.selectPattern(drums.id);
  viewOption('Mute removed steps');
  const hats = JSON.stringify(drums.notes[hat.id]);
  for (const muted of [true, false]) {
    const hit = pad(hat, 0);
    pointer(hit, 'pointerdown');
    pointer(hit, 'pointerup');
    ok(`swung hat ${muted ? 'mutes' : 'restores'} its original event`, hit.classList.contains('muted') === muted &&
      (muted ? drums.notes[hat.id].find((n) => n.s === 0.5).m : JSON.stringify(drums.notes[hat.id]) === hats));
  }
  viewOption('Mute removed steps');
  const history = store.undoStack.length;
  pointer(pad(kick, 1), 'pointerdown');
  pointer(pad(kick, 7), 'pointermove');
  pointer(pad(kick, 7), 'pointerup');
  ok('fast step drag fills skipped pads with one undo frame', row(kick).querySelectorAll('.cr-pad.on').length === 10 && store.undoStack.length === history + 1);
  store.undo();
  ok('undo reverses one gesture', row(kick).querySelectorAll('.cr-pad.on').length === 4);
  const grid = q('.cr-rows');
  const key = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true }));
  const active = () => document.getElementById(grid.getAttribute('aria-activedescendant'));
  store.currentPattern.bars = 256;
  store.emit('notes');
  grid.focus();
  key(grid, 'End');
  key(grid, 'ArrowDown');
  const target = active();
  const r = target.getBoundingClientRect();
  ok('keyboard reaches step 4096 on the next channel without thousands of tab stops', target.dataset.step === '4095' &&
    target.closest('.cr-row') === row(store.project.channels[1]) && r.right <= q('.cr-scroll').getBoundingClientRect().right &&
    grid.querySelectorAll('button:not([tabindex="-1"])').length <= 4);
  key(grid, ' ');
  ok('space edits the focused pad without starting transport', target.classList.contains('on') && !a.transport.playing &&
    target.getAttribute('aria-selected') === 'true' && target.getAttribute('aria-label').includes('78%'));
  key(grid, 'Delete');
  key(grid, 'PageUp');
  ok('delete and beat navigation work in the virtualized grid', !target.classList.contains('on') && active().dataset.step === '4091');
  key(grid, 'Home');
  ok('Home brings the first column back into view', active().dataset.step === '0' && q('.cr-scroll').scrollLeft < 2);
  key(grid, 'Escape');
  ok('Escape returns focus to the rack transport shortcuts', document.activeElement === q('.cr-scroll'));
  return log.join('\n');
})()
