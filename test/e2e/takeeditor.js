// Listen to a phrase without editing it, then commit it and inspect the actual offline mix.
(async () => {
  const a = window.openstudio, s = a.store, log = [];
  const ok = (name, match, value) => log.push((match ? 'ok ' : 'FAIL ') + name + (match || value == null ? '' : ' ' + JSON.stringify(value)));
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const win = a.wm.get('playlist');
  const grid = win.body.querySelector('.pr-scroller');
  const q = (selector) => document.querySelector('.tk-editor ' + selector);
  const key = (key, options = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...options,
  }));
  const pressed = (what) => q('.tk-' + what)?.getAttribute('aria-pressed') === 'true';
  const button = (what) => q('.tk-' + what).click();
  const field = (name) => q('input[name=' + name + ']');
  const change = (name, value) => {
    const input = field(name);
    input.focus();
    input.value = value;
    key('Enter');
  };
  const compare = async () => {
    grid.focus();
    key('T', { shiftKey: true, code: 'KeyT' });
    await settle();
  };
  const selected = () => q('[aria-selected=true]')?.dataset.pass;
  const previews = () => [...a.engine.voices].filter((v) => v.preview && v.cutAt == null);
  s.resetToDefault();
  a.transport.setMode('song');
  s.project.bpm = 120;
  a.ui.snap = 'step';
  const takes = [0.125, 0.25, 0.375].map((level, i) => {
    const buffer = new AudioBuffer({ length: (i === 2 ? 2 : 4) * 48000, sampleRate: 48000 });
    buffer.getChannelData(0).fill(level);
    return { step: 0, group: 1, mute: i !== 1, buffer };
  });
  a.actions.addAudioTakes(takes);
  s.project.loop = { start: 8, end: 20 };
  s.emit('loop');
  const before = s.snapshot(), count = s.undoStack.length;
  win.show();
  await settle();
  grid.focus();
  key('Home');
  await compare();
  const list = q('.tk-list');
  ok('Shift T opens the focused take without selecting or moving it', document.activeElement === list && selected() === '1' &&
    list.getAttribute('role') === 'listbox' && q('#' + list.getAttribute('aria-activedescendant'))?.dataset.pass === '1');
  await settle();
  const paint = q('.tk-wave canvas');
  ok('the comparison draws the waveforms and distinguishes the live pass', paint.width > 300 &&
    q('[data-pass="2"] .tk-state strong').textContent === 'In edit' && list.scrollWidth === list.clientWidth);
  button('playlist');
  button('loop');
  ok('a Playlist range fills one-based bar and step fields', field('Start').value === '1:9' &&
    field('End').value === '2:5' && pressed('playlist') && pressed('loop'));
  q('.tk-loop').focus();
  key('Home');
  ok('the arrow controls return from a button to pass navigation', document.activeElement === list);
  key(' ');
  await settle();
  const [first] = previews();
  ok('playing a take solos it through the master without starting the transport', first?.nodes[0]?.buffer === takes[0].buffer &&
    list.classList.contains('playing') && !a.transport.playing);
  key('ArrowDown');
  ok('cursor playback follows the selection and fades out the previous voice', selected() === '2' &&
    first?.cutAt != null && previews().some((v) => v.nodes[0].buffer === takes[1].buffer));
  key('ArrowUp');
  button('current');
  ok('the original can be auditioned without applying or changing selection', pressed('current') &&
    selected() === '1' && s.snapshot() === before && previews().some((v) => v.nodes[0].buffer === takes[1].buffer));
  key('Escape');
  await settle();
  ok('Escape stops audition, restores focus and leaves no undo frame', !q('.tk-list') && !previews().length &&
    document.activeElement === grid && s.snapshot() === before && s.undoStack.length === count);
  await compare();
  key('End');
  button('playlist');
  button('apply');
  ok('the last incomplete pass cannot replace a longer phrase', q('.tk-message')?.textContent.includes('cover') && s.snapshot() === before);
  change('Start', '2:17');
  ok('invalid step entry blocks playback and edits', q('.tk-play').disabled && q('.tk-apply').disabled);
  change('Start', '1:8.5');
  ok('the keyboard can edit fractional steps', field('Start').value === '1:8.5' && !q('.tk-apply').disabled && !pressed('playlist'));
  button('whole');
  const box = q('[data-pass="1"] .tk-wave');
  const r = box.getBoundingClientRect();
  const rows = q('.tk-list');
  rows.setPointerCapture = () => {};
  function point(type, step) {
    box.dispatchEvent(new PointerEvent(type, { pointerId: 12, button: 0, bubbles: true, cancelable: true,
      clientX: r.left + r.width * step / 32, clientY: r.top + 10 }));
  }
  point('pointerdown', 20);
  point('pointermove', 1);
  point('pointerup', 20);
  ok('returning to the anchor cancels a sweep', pressed('whole') && !rows.classList.contains('partial'));
  point('pointerdown', 20);
  point('pointermove', 16);
  point('pointerup', 8);
  ok('a reverse sweep selects the intended waveform and snapped phrase', selected() === '1' && pressed('playlist'));
  key('Enter');
  await settle();
  const active = document.getElementById(grid.getAttribute('aria-activedescendant'));
  ok('Enter applies the phrase and keeps the cursor on the audible piece', !q('.tk-body') && s.undoStack.length === count + 1 &&
    active?.getAttribute('aria-label').includes('bar 1, step 9') && active.getAttribute('aria-selected') === 'true');
  const { renderSteps } = await import('./src/audio/render.js');
  const audio = await renderSteps(s, 32, { tail: 0, sampleRate: 48000, configure: (e) => e.bypassLimiter() });
  const levels = [4, 12, 24].map((step) => audio.getChannelData(0)[step * 6000]);
  ok('the mix keeps the old pass on both sides of the phrase', levels.every((v, i) => Math.abs(v - [0.25, 0.125, 0.25][i]) < 0.0001), levels);
  await compare();
  ok('reopening a comp shows split pieces as three passes', q('.tk-list').children.length === 3 &&
    q('[data-pass="2"] .tk-state strong').textContent === 'Partial');
  button('current');
  button('cancel');
  await settle();
  s.undo();
  ok('one undo restores the entire pass and all samples', s.snapshot() === before && s.samples.size === 3 && !previews().length);
  await compare();
  s.project.name = 'Concurrent change';
  button('apply');
  ok('a later edit blocks a stale comparison', q('.tk-message')?.textContent.includes('changed') && s.project.playlist.clips.length === 3);
  key('Escape');
  return log.join('\n');
})()
