// Calibrate and audition an isolated recording in the real desktop graph.
(async () => {
  const a = window.openstudio, { store, engine, transport } = a;
  const { encodeWav } = await import('./src/audio/wav.js');
  const { compareGains } = await import('./src/audio/mixpreview.js');
  const { faderToGain } = await import('./src/util.js');
  const log = [];
  const ok = (name, value, detail = '') => log.push((value ? 'ok ' : 'FAIL ') + name + (value ? '' : ' ' + detail));
  const q = (s) => document.querySelector(s);
  const sleep = (t) => new Promise((resolve) => setTimeout(resolve, t));
  const key = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const wait = async (ready) => {
    for (let i = 0; i < 500; i++) {
      if (q('.am-error')?.textContent) throw new Error(q('.am-error').textContent);
      if (ready()) return;
      await sleep(30);
    }
    throw new Error('Timed out waiting for the comparison');
  };
  const button = () => q('.am-body .primary');
  const measure = async () => {
    button().click();
    await wait(() => !q('.am-review').hidden);
  };
  const listen = () => q('.am-listen').getAttribute('aria-pressed') === 'true';
  store.resetToDefault();
  store.project.mode = 'song';
  store.project.bpm = 120;
  store.project.loop = { start: 2.5, end: 5.5 };
  transport.setLoop(true);
  const input = new AudioBuffer({ sampleRate: 44100, length: 44100 });
  for (let i = 0; i < input.length; i++) input.getChannelData(0)[i] = 0.4 * Math.sin(i * 0.12);
  const id = store.addSample('Recording.wav', encodeWav(input, { bits: 32 }), input);
  store.project.playlist.tracks[1].mixer = 7;
  store.addClip({ type: 'audio', track: 1, sampleId: id, start: 0, len: 8 });
  a.wm.get('mixer').show();
  const before = store.snapshot(), count = store.undoStack.length;
  q('.mx-auto-mix').click();
  ok('the mixer opens on the current loop and preserves routing by default', q('[name=scope]').value === 'loop' && q('[name=mode]').value === 'levels');
  button().click();
  q('.am-back').click();
  await sleep(120);
  ok('changing settings while measuring cancels the old work', !q('.am-settings').hidden && q('.am-review').hidden && !button().disabled);
  await measure();
  ok('measurement leaves the project intact and shows the recording level',
    store.snapshot() === before && q('.am-rms') && !button().disabled && q('.am-results').scrollWidth === q('.am-results').clientWidth);
  ok('matching reduces only the louder pass', compareGains(0.4, 0.1).join() === '0.25,1' && compareGains(0, 0.1).join() === '1,1');

  const ctx = engine.ctx, make = ctx.createBufferSource;
  const starts = [], stopped = [];
  ctx.createBufferSource = function () {
    const source = make.call(ctx);
    const start = source.start.bind(source), stop = source.stop.bind(source);
    source.start = (...args) => {
      if (source.loop) starts.push([args[0], source.buffer]);
      start(...args);
    };
    source.stop = (...args) => {
      if (source.loop) stopped.push(args[0]);
      stop(...args);
    };
    return source;
  };
  try {
    q('.am-listen').click();
    await wait(listen);
    const [first, second] = starts;
    ok('both preview buffers start at the same clock time and cover the selected passage',
      starts.length === 2 && first[0] === second[0] && Math.abs(first[1].duration - 0.375) < 0.0001 &&
      first[1].length === second[1].length && first[1].getChannelData(0).some((v, i) => Math.abs(v - second[1].getChannelData(0)[i]) > 0.005));
    key('a');
    q('.am-compare input').click();
    ok('A selects the original, without restarting either preview', q('.am-switch button').getAttribute('aria-pressed') === 'true' && starts.length === 2);
    key('b');
    ok('B selects the proposal without changing the live mixer', q('.am-switch button:last-child').getAttribute('aria-pressed') === 'true' &&
      !transport.playing && store.snapshot() === before);
    button().click();
    await sleep(50);
    ok('apply stops both previews and writes a single undo entry', stopped.length === 2 && !q('.am-body') &&
      faderToGain(store.project.mixer[7].vol) < 0.9 && store.undoStack.length === count + 1);
    ok('undo restores the original mix', store.undo() && store.snapshot() === before);
    const next = a.actions.autoMix();
    await measure();
    store.project.mixer[7].vol = 0.45;
    store.emit('mixer');
    button().click();
    ok('a concurrent mixer edit takes priority over a stale proposal', q('.am-error').textContent.includes('changed') &&
      button().disabled && store.project.mixer[7].vol === 0.45);
    key('Escape');
    ok('escape closes the review', await next === null && !q('.am-body'));
    const last = a.actions.autoMix();
    await measure();
    q('.am-listen').click();
    key('Escape');
    await last;
    await sleep(120);
    ok('closing during preview rendering leaves no delayed playback', !q('.am-body') && starts.length === 2 && stopped.length === 2);
  } finally { ctx.createBufferSource = make; }
  return log.join('\n');
})()
