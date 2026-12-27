(async () => {
  const app = window.openstudio;
  const { store, actions, transport, input, engine } = app;
  const { noteScale } = await import('./src/notescale.js');
  const win = app.wm.get('settings');
  const log = [];
  const ok = (what, pass, detail) => log.push((pass ? 'ok ' : 'FAIL ') + what + (pass || !detail ? '' : ' ' + JSON.stringify(detail)));
  const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const q = (s) => win.body.querySelector(s);
  const keys = () => q('.inst-keys');
  const note = (p) => q('[data-note="' + p + '"]');
  const lit = (p) => note(p)?.getAttribute('aria-pressed') === 'true';
  const event = (el, key, type = 'keydown') => el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
  const pointer = (type, id, p, y = 0.85) => {
    const btn = note(p);
    const box = btn.getBoundingClientRect();
    keys().setPointerCapture = () => {};
    const target = type === 'pointerdown' ? btn : keys();
    target.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', button: 0, bubbles: true, cancelable: true,
      clientX: box.left + box.width / 2, clientY: box.top + box.height * y }));
  };
  const on = [], off = [];
  const oldOn = transport.recordNoteOn, oldOff = transport.recordNoteOff;
  transport.recordNoteOn = (ch, pitch, vel, key) => on.push([ch.id, pitch, vel, key]);
  transport.recordNoteOff = (ch, pitch, key) => off.push([ch.id, pitch, key]);

  win.el.classList.add('resizing');
  const synth = actions.addChannel('synth');
  const organ = actions.addChannel('organ');
  actions.openChannelSettings(synth.id);
  win.setRect(0, 0, 728, 496);
  await tick();
  // The floating window can still be in its opening transition.
  await Promise.all(win.el.getAnimations().map((a) => a.finished.catch(() => {})));
  ok('opening an instrument directs live keys to that channel', store.selectedChannel === synth &&
    note(60)?.textContent === 'C5' && keys().querySelectorAll('[tabindex="0"]').length === 1);
  pointer('pointerdown', 2, 60, 0.15);
  pointer('pointerdown', 3, 63);
  ok('black and white keys have independent velocity and recording identities',
    lit(60) && lit(63) && on[0][0] === synth.id && on[0][2] < 0.45 && on[1][2] > 0.75 && on[0][3] !== on[1][3]);
  pointer('pointerup', 2, 60);
  ok('lifting one finger leaves the other key sounding', !lit(60) && lit(63) && off[0][2] === on[0][3]);
  pointer('pointercancel', 3, 63);
  ok('a cancelled touch lets go of its note', !input.pressed(63));
  synth.params.mono = true;
  store.emit('channelParams', synth.id);
  pointer('pointerdown', 4, 60);
  const bank = [...engine.voices].at(-1);
  pointer('pointermove', 4, 67);
  ok('sliding over the manual uses legato and releases the previous pitch',
    !lit(60) && lit(67) && bank.pitchAbs === 67 && !bank.released && [...engine.voices].at(-1) === bank,
    [lit(60), lit(67), bank.pitchAbs, bank.released]);
  pointer('lostpointercapture', 4, 67);
  ok('losing capture stops the final pitch', bank.released && !lit(67));

  app.ui.noteScale = { ...noteScale(0, [0, 2, 4, 5, 7, 9, 11]), keys: true };
  pointer('pointerdown', 5, 61);
  ok('the on-screen scale setting highlights and records the resolved note', lit(60) && !lit(61) && on.at(-1)[1] === 60);
  app.ui.noteScale = null;
  pointer('pointerup', 5, 61);
  ok('releasing a snapped key after a scale change still ends the original note', off.at(-1)[1] === 60 && !lit(60));
  note(60).focus();
  event(note(60), 'ArrowRight');
  event(document.activeElement, ' ');
  ok('arrow navigation and Space play through the same input path', document.activeElement === note(61) && lit(61) && !transport.playing,
    [document.activeElement.dataset.note, lit(61), transport.playing]);
  event(document.activeElement, ' ', 'keyup');
  ok('Space release stops the key', !lit(61));
  input.noteOn('outside', 60, 0.6, 'midi:test:0');
  pointer('pointerdown', 7, 64);
  win.toggleCollapse();
  ok('collapse releases only the notes started by the instrument panel', input.pressed(60) && !input.pressed(64));
  win.toggleCollapse();
  await tick();
  pointer('pointerdown', 8, 65);
  win.hide();
  ok('hiding the panel releases its keys and preserves MIDI input', !input.pressed(65) && input.pressed(60));
  store.selectChannel(organ.id);
  win.show();
  await tick();
  ok('reopening follows the selected instrument and any held input', !!q('.inst-drawbar') && lit(60));
  input.noteOff('outside');
  const shift = q('.inst-octave button:last-child');
  const first = +q('.inst-key').dataset.note;
  pointer('pointerdown', 9, 64);
  shift.click();
  ok('octave change releases held keys before moving the range', !input.pressed(64) && +q('.inst-key').dataset.note === first + 12);
  for (let i = 0; i < 12; i++) shift.click();
  ok('the top octave stops at G10', shift.disabled && !!note(127) && !note(128));
  const lower = q('.inst-octave button');
  for (let i = 0; i < 12; i++) lower.click();
  ok('the bottom octave stops at C0', lower.disabled && !!note(0));
  pointer('pointerdown', 11, 12);
  store.selectChannel(synth.id);
  ok('channel switches release held keys and remember each range', !input.pressed(12) && !!note(60));
  win.setRect(0, 0, 420, 460);
  await tick();
  ok('a narrow keyboard reduces its range and keeps C5 within reach',
    !!note(60) && note(60).getBoundingClientRect().width > 17 && keys().scrollWidth <= keys().clientWidth + 1);
  ok('every key that entered recording was released once', on.length === off.length &&
    on.every(([id, p, , k]) => off.some(([i, pitch, key]) => i === id && pitch === p && key === k)));
  transport.recordNoteOn = oldOn;
  transport.recordNoteOff = oldOff;
  engine.killAll();
  return log.join('\n');
})()
