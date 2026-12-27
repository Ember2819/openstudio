// Exercise the real canvas, scroll ranges and project model in the WebView.
(async () => {
  const a = window.openstudio, store = a.store, transport = a.transport;
  const log = [];
  const ok = (label, value) => log.push(`${value ? 'ok' : 'FAIL'} ${label}`);
  const settle = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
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
  // Wait for the real opening and maximize transitions before measuring.
  await settle();
  await Promise.all(piano.el.getAnimations().map((animation) => animation.finished.catch(() => {})));
  await settle();
  const initialScale = px();
  ok('maximizing the opening view fits the pattern and its pitch range', Math.abs(center() - 58.5) < 1 &&
    Math.abs(initialScale * 32 - grid.clientWidth + 14) < 2 && visible(31, 53) && visible(0, 64));
  const history = store.undoStack.length;
  click(grid, 9, 64);
  key('%', 'Digit5', { shiftKey: true });
  await settle();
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
  store.resetToDefault();
  await settle();
  a.ui.typingPiano = false;
  a.ui.snap = 'step';
  const notes = () => store.currentPattern.notes[store.selectedChannel.id] || [];
  const tool = (name) => q(`.pr-tools [data-tool="${name}"]`).click();
  const stroke = (start, end, props) => {
    pointer(grid, 'pointerdown', ...start, props);
    pointer(grid, 'pointermove', ...end, props);
    pointer(grid, 'pointerup', ...end, props);
  };
  key('b', 'KeyB');
  ok('Paint shortcut selects a tool when the typing piano is disabled', q('.pr-tools [data-tool="paint"]').getAttribute('aria-pressed') === 'true');
  stroke([0.25, 60], [7.25, 60]);
  ok('a single sweep paints every skipped cell with one undo', notes().length === 8 && store.undoStack.length === 1);
  stroke([0.25, 60], [7.25, 60]);
  ok('painting the same steps again preserves history and the original hits', notes().length === 8 && store.undoStack.length === 1);
  stroke([6.75, 60], [1.25, 60], { button: 2 });
  ok('swept right drag erases short notes in reverse', notes().length === 2 && notes()[0].s === 0 && notes()[1].s === 7);
  store.undo();
  ok('one undo restores the erased notes', notes().length === 8);
  tool('drum');
  click(grid, 0.5, 60);
  ok('drum mode mutes rather than duplicates a hit', notes().length === 8 && notes()[0].m);
  click(grid, 0.5, 60);
  ok('the second click restores a drum hit', !notes()[0].m);
  tool('draw');
  stroke([0.5, 60], [8.5, 62], { shiftKey: true });
  ok('shift drag clones with pitch and time displacement', notes().length === 9 && notes().at(-1).p === 62 && notes().at(-1).s === 8 &&
    notes()[0].p === 60 && notes()[0].s === 0);
  const beforePan = store.snapshot();
  stroke([5.5, 61], [3.5, 61], { button: 1 });
  ok('middle drag pans without adding notes', store.snapshot() === beforePan && grid.scrollLeft > 0);
  q('.pr-fit').click();
  const note = (p) => ({ s: 4, l: 4, p, v: 0.71, fine: 31 });
  store.currentPattern.notes[store.selectedChannel.id] = [note(62), note(61), note(60)];
  store.emit('notes');
  key('d', 'KeyD', { ctrlKey: true });
  tool('slice');
  stroke([5, 62], [7, 60]);
  ok('diagonal slices split three notes and preserve expression', notes().length === 6 &&
    notes().slice(3).map((n) => n.s).join(',') === '5,6,7' && notes().every((n) => n.fine === 31));
  store.undo();
  tool('draw');
  stroke([4.04, 62], [5.04, 62]);
  ok('left trim preserves the end of a note', notes()[0].s === 5 && notes()[0].l === 3);
  store.undo();
  pointer(grid, 'pointerdown', 6, 62);
  pointer(grid, 'pointermove', 15, 62);
  pointer(grid, 'pointermove', 6, 62);
  pointer(grid, 'pointerup', 6, 62);
  ok('moving across the end and back leaves no empty bar', store.currentPattern.bars === 1);
  const next = store.project.channels[1];
  store.currentPattern.notes[next.id] = [note(64)];
  store.emit('notes');
  click(grid, 5.5, 64, { button: 2 });
  click(grid, 5.5, 64, { button: 2 });
  ok('double right-clicking a ghost switches to its channel without erasing', store.selectedChannel === next && notes().length === 1);
  key('v', 'KeyV', { ctrlKey: true, altKey: true });
  stroke([5.5, 61], [6.5, 61]);
  ok('editable ghosts move a note in its original channel', store.selectedChannel.id === store.project.channels[0].id && notes()[1].s === 5);
  pointer(grid, 'pointerdown', 5.5, 61);
  store.addPattern();
  pointer(grid, 'pointermove', 14.5, 61);
  pointer(grid, 'pointerup', 14.5, 61);
  ok('a pattern change cancels an active drag', notes().length === 0 && store.project.patterns[0].notes[store.selectedChannel.id][1].s === 5);
  const lane = q('.pr-vel');
  const captureLane = lane.setPointerCapture;
  lane.setPointerCapture = () => {};
  const low = { p: 60, s: 3, l: 1, v: 0.25 }, high = { p: 64, s: 3, l: 1, v: 0.8 };
  store.currentPattern.notes[store.selectedChannel.id] = [low, high, { p: 62, s: 5, l: 1, v: 0.8 }];
  store.emit('notes');
  q('.pr-fit').click();
  await settle();
  const lanePoint = (type, step, v, button = 0) => {
    const r = lane.getBoundingClientRect();
    pointer(lane, type, step, 0, { button, clientY: r.bottom - 8 - (v * 127 - 1) / 126 * (r.height - 16) });
  };
  lanePoint('pointerdown', 3, 0.75);
  lanePoint('pointermove', 3, 0.35);
  lanePoint('pointerup', 3, 0.35);
  ok('a velocity drag picks the closest handle and stays on that chord voice', low.v === 0.25 && Math.abs(high.v - 0.35) < 0.02);
  const beforeWheel = store.undoStack.length;
  const r2 = grid.getBoundingClientRect();
  for (let i = 0; i < 3; i++) grid.dispatchEvent(new WheelEvent('wheel', {
    altKey: true, deltaY: -100, cancelable: true, bubbles: true,
    clientX: r2.left + 3.5 * px() - grid.scrollLeft, clientY: r2.top + (127.5 - 60) * row() - grid.scrollTop,
  }));
  ok('Alt-wheel changes velocity at the pointer with one undo per gesture', low.v === 0.4 && store.undoStack.length === beforeWheel + 1);
  lane.focus();
  const laneKey = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  laneKey(lane, 'ArrowRight');
  const oldHigh = high.v;
  laneKey(lane, 'ArrowUp');
  ok('the event slider visits individual chord voices and announces the adjusted value',
    Math.abs(high.v - oldHigh - 0.01) < 1e-6 && Number(lane.getAttribute('aria-valuenow')) === high.v && lane.getAttribute('aria-label').includes('E5'));
  const split = q('.pr-lane-divider');
  const h = lane.offsetHeight;
  laneKey(split, 'ArrowUp');
  await settle();
  ok('keyboard lane resizing updates both the control and the canvas', lane.offsetHeight === h + 8 &&
    Number(split.getAttribute('aria-valuenow')) === h + 8 && lane.width === Math.round(grid.clientWidth * devicePixelRatio));
  piano.hide();
  await settle();
  piano.show();
  ok('a reopened piano uses the saved split before measuring the note grid', lane.offsetHeight === h + 8);
  const gridHeight = grid.clientHeight;
  lane.focus();
  lane.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  await settle();
  ok('Shift+Enter expands the grid and restores playback keys when hiding events',
    document.activeElement === root && lane.offsetHeight === 0 && grid.clientHeight > gridHeight &&
    split.getAttribute('aria-valuenow') === '0');
  piano.hide();
  piano.show();
  await settle();
  ok('a hidden event lane stays hidden on reopening', lane.offsetHeight === 0);
  split.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true, bubbles: true, button: 2 }));
  await settle();
  ok('right-clicking the divider restores the exact previous split', lane.offsetHeight === h + 8 && grid.clientHeight === gridHeight);
  laneKey(split, 'Enter');
  await settle();
  ok('resetting the event divider restores the original layout', lane.offsetHeight === h);
  lane.setPointerCapture = captureLane;
  const midi = Uint8Array.from([
    77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    77, 84, 114, 107, 0, 0, 0, 12, 1, 0x90, 127, 1, 1, 0x80, 127, 0, 0, 255, 47, 0,
  ]);
  function drop() {
    const e = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: r2.left + 6.5 * px() - grid.scrollLeft });
    Object.defineProperty(e, 'dataTransfer', { value: { files: [{ name: 'test.mid', arrayBuffer: async () => midi.buffer }] } });
    grid.dispatchEvent(e);
  }
  const beforeDrop = store.undoStack.length;
  drop();
  await settle();
  key('b', 'KeyB', { ctrlKey: true });
  ok('dropping MIDI and duplicating preserves one-tick timing, minimum velocity and the top key',
    notes().length === 5 && notes().slice(-2).every((n, i) => n.p === 127 && n.v === 1 / 127 && n.l === 1 / 24 &&
      Math.abs(n.s - 6 - i - 1 / 24) < 1e-9));
  store.undo();
  store.undo();
  drop();
  const destination = store.selectedChannel.id;
  store.selectChannel(store.project.channels[1].id);
  await settle();
  ok('a MIDI drop refuses to follow a channel change during file reading', !notes().length &&
    store.currentPattern.notes[destination].length === 3 && store.undoStack.length === beforeDrop);
  const target = q('.pr-chan');
  target.click();
  const sizes = [...document.querySelectorAll('.menu .m-short')].map((el) => el.textContent);
  ok('the channel picker shows note counts and marks empty parts', sizes[0] === '3 notes' && sizes[1] === 'Empty');
  laneKey(document.activeElement, 'Escape');
  target.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true }));
  ok('the channel wheel wraps to the next part with notes from an empty part', store.selectedChannel.id === destination);
  target.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, cancelable: true, bubbles: true }));
  ok('Ctrl-wheel also reaches empty channels', store.selectedChannel === store.project.channels[1]);
  laneKey(target, 'ArrowUp');
  ok('keyboard navigation uses the same channel filter', store.selectedChannel.id === destination);
  target.dispatchEvent(new MouseEvent('contextmenu', { button: 2, cancelable: true, bubbles: true }));
  ok('a right-click opens the current instrument settings', a.wm.get('settings').visible && store.selectedChannel.id === destination);
  a.wm.get('settings').hide();
  q('.pr-fit').click();
  await settle();

  const keys = q('.pr-keys');
  const captureKeys = keys.setPointerCapture;
  keys.setPointerCapture = () => {};
  const play = (type, pointerId, pitch) => pointer(keys, type, 0, pitch, {
    pointerId, pointerType: 'touch',
    clientY: keys.getBoundingClientRect().top + (127.5 - pitch) * row() - grid.scrollTop,
  });
  const seen = [];
  a.on('keyboardNote', ({ pitch, on }) => seen.push([pitch, on]));
  play('pointerdown', 2, 60);
  play('pointerdown', 3, 60);
  play('pointercancel', 2, 60);
  ok('a finger lifting at unison leaves the other key lit', seen.length === 2 && seen.every(([p, on]) => p === 60 && on));
  play('pointermove', 3, 63);
  window.dispatchEvent(new Event('blur'));
  ok('sliding between keys and leaving the window release both pitches',
    JSON.stringify(seen.slice(2)) === JSON.stringify([[60, false], [63, true], [63, false]]));
  transport.setMode('pattern');
  transport.setRecordNotes(true);
  transport.setRecording(true);
  transport.seek(0);
  transport.play();
  const count = notes().length;
  play('pointerdown', 5, 60);
  play('pointerdown', 6, 64);
  ok('on-screen chords use separate recording voices', transport.openRecordNotes.size === 2 && notes().length === count + 2);
  play('lostpointercapture', 6, 64);
  ok('losing capture stops just that finger', transport.openRecordNotes.size === 1 && seen.at(-1)[0] === 64 && !seen.at(-1)[1]);
  piano.hide();
  ok('closing the piano finishes every remaining note', !transport.openRecordNotes.size && seen.at(-1)[0] === 60 && !seen.at(-1)[1]);
  transport.stop();
  transport.setRecording(false);
  store.resetToDefault();
  store.addChannel({ name: 'Tone', type: 'synth' });
  piano.show();
  q('.pr-fit').click();
  await settle();
  const pick = (label) => [...document.querySelectorAll('.menu .m-label')].find((el) => el.textContent === label).click();
  const choose = (label) => { q('.pr-scale').click(); pick(label); };
  const stamp = (label) => { q('.pr-stamp').click(); pick(label); };
  const pitchList = () => notes().map((n) => n.p).join(',');
  tool('draw');
  choose('Draw and move notes');
  click(grid, 0.2, 61);
  ok('Draw snaps to the closest scale pitch when enabled', pitchList() === '60');
  ok('the new project starts with the current grid length instead of the previous song’s resize', notes()[0].l === 1);
  const undos = store.undoStack.length;
  stroke([0.5, 60], [0.5, 61]);
  ok('a pitch drag inside the same snapped key costs no undo', pitchList() === '60' && store.undoStack.length === undos);
  stamp('Scale triad');
  click(grid, 2.3, 60);
  stroke([2.5, 60], [3.5, 62]);
  ok('moving a diatonic stamp revoices the chord in the selected scale',
    pitchList() === '60,62,65,69' && notes().slice(1).every((n) => n.s === 3));
  tool('paint');
  stroke([5.2, 60], [9.2, 64]);
  ok('painting a scale triad computes every skipped chord separately', pitchList().endsWith('60,64,67,60,64,67,62,65,69,62,65,69,64,67,71'));
  stamp('Off (single notes)');
  choose('On-screen piano keys');
  play('pointerdown', 21, 61);
  play('pointerup', 21, 61);
  ok('live snapping is explicit and the toolbar shows when live input is affected', seen.at(-1)[0] === 60 &&
    !!document.querySelector('.typing-piano.scale-input'));
  a.input.noteOn('qa', 61);
  a.input.noteOff('qa');
  ok('enabling roll keys alone leaves typing unaltered', seen.at(-1)[0] === 61);
  document.querySelector('.typing-piano').dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
  pick('Typing keyboard');
  a.input.noteOn('qa', 61);
  a.input.noteOff('qa');
  ok('the toolbar can independently enable scale snapping for typing', seen.at(-1)[0] === 60);
  store.undo();
  ok('undo keeps scale aids in this project', a.ui.noteScale?.typing);
  store.resetToDefault();
  ok('a different project cannot inherit a hidden live scale', !a.ui.noteScale && !document.querySelector('.typing-piano.scale-input'));
  keys.setPointerCapture = captureKeys;
  for (const restore of captures) restore();
  return log.join('\n');
})()
