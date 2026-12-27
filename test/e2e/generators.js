// Instrument graphs share the numeric controls, with real keyboard and pointer input.
(async () => {
  const app = window.openstudio;
  const { store, actions, engine } = app;
  const { PARAM_META } = await import('./src/audio/instruments.js');
  const win = app.wm.get('settings');
  const log = [];
  const ok = (what, pass, detail) => log.push((pass ? 'ok ' : 'FAIL ') + what + (pass || !detail ? '' : ' ' + JSON.stringify(detail)));
  const q = (s) => win.body.querySelector(s);
  const all = (s) => [...win.body.querySelectorAll(s)];
  const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const key = (el, key, type = 'keydown') => el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
  const send = (el, type, x, y, pointerId = 10) => {
    if (type === 'pointerdown') el.setPointerCapture = () => {};
    el.dispatchEvent(new PointerEvent(type, { pointerId, button: 0, bubbles: true, cancelable: true, clientX: x, clientY: y }));
  };
  const at = (el, type, x, y, id) => {
    const r = el.getBoundingClientRect();
    send(el, type, r.left + r.width * x, r.top + r.height * y, id);
  };
  const add = (type) => {
    const ch = actions.addChannel(type);
    actions.openChannelSettings(ch.id);
    win.setRect(0, 0, 728, 496);
    return ch;
  };
  win.el.classList.add('resizing');
  const instruments = new Map();
  for (const type of ['pluck', 'organ', 'sfx', 'fm', 'wavetable', 'synth']) {
    const ch = add(type);
    instruments.set(type, ch.id);
    const expected = PARAM_META[type].map((m) => m.key).sort().join();
    ok(type + ' still exposes every parameter once', all('.cs-param').map((el) => el.dataset.param).sort().join() === expected);
    const clips = [];
    for (const width of [420, 480, 640, 690, 728, 768]) {
      win.setRect(0, 0, width, 496);
      const panel = q('.inst-panel');
      const cropped = all('.cs-param > span, .cs-value, .cs-param .dd').filter((el) => el.scrollWidth > el.clientWidth + 1);
      if (win.body.scrollWidth > win.body.clientWidth || panel.scrollWidth > panel.clientWidth || cropped.length ||
        q('.cs-preset').clientWidth < 70 || (width === 728 && panel.scrollHeight > panel.clientHeight + 1)) {
        clips.push([width, cropped.map((el) => el.textContent), panel.clientHeight, panel.scrollHeight, q('.cs-preset').clientWidth]);
      }
    }
    ok(type + ' reflows without losing controls on small desktops and tiles', !clips.length, clips);
  }

  await tick();
  const synth = store.selectedChannel;
  const graph = q('.inst-envelope');
  const curve = () => graph.querySelector('.curve').getAttribute('d');
  const decay = q('[data-stage=decay]');
  const start = decay.getBoundingClientRect(), x = start.left + start.width / 2, y = start.top + start.height / 2;
  const before = curve(), original = { ...synth.params };
  const undo = store.undoStack.length;
  graph.setPointerCapture = () => {};
  send(decay, 'pointerdown', x, y);
  send(graph, 'pointerup', x, y);
  ok('a handle click leaves both the envelope and history intact', curve() === before && store.undoStack.length === undo);
  send(decay, 'pointerdown', x, y);
  send(graph, 'pointermove', x + 4, y + 5);
  send(graph, 'pointerup', x + 12, y + 20);
  const edited = curve();
  ok('dragging decay changes time and level, with one undo and the final pointer coordinates',
    edited !== before && synth.params.decay > original.decay && synth.params.sustain < original.sustain - 0.25 &&
    store.undoStack.length === undo + 1 && q('.cs-preset').textContent === 'Custom');
  store.undo();
  ok('undo restores the instrument and its graph', q('.inst-envelope .curve').getAttribute('d') === before &&
    store.selectedChannel.params.sustain === original.sustain);
  store.redo();
  ok('redo restores both edited values', q('.inst-envelope .curve').getAttribute('d') === edited);
  const editedCh = store.selectedChannel;
  const wave = q('[data-param=wave1] path.curve');
  const path = wave.getAttribute('d');
  editedCh.params.wave1 = 'pulse25';
  store.emit('channelParams', editedCh.id);
  ok('an external wave change redraws the existing oscillator', wave.isConnected && wave.getAttribute('d') !== path);
  const select = (type) => {
    actions.openChannelSettings(instruments.get(type));
    return store.selectedChannel;
  };
  const table = select('wavetable');
  const morph = q('.inst-table'), current = q('.inst-table .curve'), initial = current.getAttribute('d');
  at(morph, 'pointerdown', 0.24, 0.5);
  at(morph, 'pointerup', 0.88, 0.5);
  ok('the morph control mixes the actual eight frames', q('.cs-preset').textContent === 'Custom' &&
    all('.inst-table .frame').length === 8 && current.getAttribute('d') !== initial && Math.abs(table.params.position - 0.88) < 0.01);
  q('.cs-preset').click();
  [...document.querySelectorAll('.menu-item')].find((n) => n.textContent.includes('Reset to initial sound')).click();
  ok('the initial sound can be recovered after editing', table.params.position === 0.3 &&
    q('.cs-preset').textContent === 'Initial sound' && current.getAttribute('d') === initial);

  const organ = select('organ');
  const bar = q('[data-param=d8] .inst-drawbar');
  const shape = q('.inst-organ-wave .curve'), previous = shape.getAttribute('d');
  key(bar, 'Home');
  ok('a drawbar can be pushed in with the keyboard', organ.params.d8 === 0 && bar.getAttribute('aria-valuenow') === '0' && shape.getAttribute('d') !== previous);
  at(bar, 'pointerdown', 0.5, 0.5);
  at(bar, 'pointerup', 0.5, 0.99);
  ok('pulling out a drawbar changes its harmonic level and readout', organ.params.d8 === 8 &&
    q('[data-param=d8] .cs-value').textContent === '8' && shape.getAttribute('d') === previous);
  const string = select('pluck');
  const pick = q('.inst-pick');
  at(pick, 'pointerdown', 0.45, 0.5);
  at(pick, 'pointerup', 0.94, 0.5);
  ok('the pick clamps to the string model range', string.params.pick === 0.5);
  const sfx = select('sfx');
  sfx.params.sound = 'boom';
  store.emit('channelParams', sfx.id);
  ok('a one-shot hides length controls that cannot change the sound',
    q('[data-param=length]').hidden && q('[data-param=follow]').hidden && !q('.inst-fixed').hidden);
  sfx.params.sound = 'riser';
  store.emit('channelParams', sfx.id);
  ok('sustained effects recover both duration controls', !q('[data-param=length]').hidden && q('.inst-fixed').hidden);
  engine.killAll();
  return log.join('\n');
})()
