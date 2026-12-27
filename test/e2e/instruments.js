// Exercise display, text entry and sampler marker editing in the actual webview.
(async () => {
  const a = window.openstudio;
  const { store, actions } = a;
  const log = [];
  const ok = (what, pass, detail) => log.push((pass ? 'ok ' : 'FAIL ') + what + (pass ? '' : ' ' + JSON.stringify(detail)));
  const win = a.wm.get('settings');
  const q = (s) => win.body.querySelector(s);
  const field = (name) => q(`[data-param="${name}"] .cs-value`);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const addFile = (name) => {
    const b = new AudioBuffer({ length: 48000, numberOfChannels: 2, sampleRate: 48000 });
    b.getChannelData(1).fill(0.8, 6400, 9000);
    return store.addSample(name, new ArrayBuffer(4), b);
  };
  const first = addFile('Keys A3.wav'), second = addFile('Keys G4.wav');
  const ch = store.addChannel({ type: 'sampler', name: 'Sampler', sampleId: first });
  ch.params.loop = true;
  actions.openChannelSettings(ch.id);
  await wait(100);
  const wave = q('.cs-wave');
  const pointer = (type, x, y) => {
    const rect = wave.getBoundingClientRect();
    wave.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, bubbles: true, cancelable: true,
      clientX: rect.left + x * rect.width, clientY: rect.top + y * rect.height }));
  };
  const capture = wave.setPointerCapture;
  wave.setPointerCapture = () => {};
  const n = store.undoStack.length;
  pointer('pointerdown', 0.001, 0.8);
  pointer('pointerup', 0.001, 0.8);
  ok('clicking an overlapping marker costs no undo entry', store.undoStack.length === n);
  pointer('pointerdown', 0.001, 0.8);
  pointer('pointermove', 0.3, 0.8);
  pointer('pointerup', 0.4, 0.8);
  ok('the lower handle moves only the loop start, including the final coordinate',
    ch.params.start === 0 && Math.abs(ch.params.loopStart - 0.4) < 0.005 && store.undoStack.length === n + 1);
  pointer('pointerdown', 0.001, 0.1);
  pointer('pointermove', 0.25, 0.1);
  pointer('pointerup', 0.25, 0.1);
  ok('the upper handle trims and its knob readout follows', Math.abs(ch.params.start - 0.25) < 0.005 && parseFloat(field('start').textContent) > 24);
  wave.setPointerCapture = capture;
  win.setRect(0, 0, 460, 476);
  // The window transition lasts up to 220 ms by default and can span
  // several slow WebKit frames. Assert the actual final dimensions.
  const end = performance.now() + 3000;
  while (win.el.offsetWidth !== 460 && performance.now() < end) await wait(20);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  ok('the backing image follows a narrow window without horizontal overflow',
    win.el.offsetWidth === 460 && Math.abs(wave.width - wave.clientWidth * devicePixelRatio) < 2 &&
    win.body.scrollWidth <= win.body.clientWidth + 1,
    [win.el.offsetWidth, wave.width, wave.clientWidth, win.body.scrollWidth, win.body.clientWidth]);
  field('attack').click();
  const input = document.querySelector('.modal-body input[name=value]');
  input.value = '13.5';
  document.querySelector('.modal-buttons .btn.primary').click();
  await wait(1);
  ok('typed milliseconds apply to the instrument in seconds', Math.abs(ch.params.attack - 0.0135) < 1e-8, ch.params.attack);
  const drop = async (id, shiftKey) => {
    const e = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(e, { shiftKey, dataTransfer: {
      files: [], types: ['text/openstudio-sample'], getData: (type) => type === 'text/openstudio-sample' ? String(id) : '',
    } });
    q('.cs-wave').dispatchEvent(e);
    await wait(50);
    return e.defaultPrevented;
  };
  const taken = await drop(second, false);
  ok('a waveform drop replaces the source without extra samples or channels', taken && ch.sampleId === second && store.samples.size === 2 && store.selectedChannel === ch);
  await drop(first, true);
  ok('Shift-drop keeps the existing source in the generated keyboard map', ch.zones?.length === 2 && store.samples.size === 2 &&
    ch.zones.some((z) => z.sampleId === first) && ch.zones.some((z) => z.sampleId === second));
  delete ch.zones;
  ch.slices = [0, 0.25, 0.5, 0.75];
  store.emit('channels');
  const write = () => {
    [...win.body.querySelectorAll('.cs-sampler-tools .dd')].find((el) => el.textContent.includes('slices')).click();
    [...document.querySelectorAll('.menu-item')].find((el) => el.textContent.includes('Write slices')).click();
    document.querySelector('.modal-body input[name=bars]').value = '3';
  };
  const commit = () => document.querySelector('.modal-buttons .btn.primary').click();
  write();
  const pat = store.currentPattern;
  pat.notes[ch.id] = [{ p: 50, s: 0, l: 1, v: 0.8 }];
  commit();
  await wait(5);
  ok('a slice dialog cannot replace notes edited while it was open', pat.notes[ch.id][0].p === 50);
  write();
  commit();
  await wait(5);
  ok('explicit three-bar slicing writes all four hits', pat.bars === 3 && pat.notes[ch.id].length === 4 &&
    pat.notes[ch.id][3].s === store.barSteps * 2.25);
  const synth = actions.addChannel('synth');
  actions.openChannelSettings(synth.id);
  const knob = q('[data-param=cutoff] .knob');
  synth.params.cutoff = 2317;
  store.emit('channelParams', synth.id);
  ok('changing a value externally updates its readout without rebuilding the knob', field('cutoff').textContent === '2317 Hz' && q('[data-param=cutoff] .knob') === knob);
  return log.join('\n');
})()
