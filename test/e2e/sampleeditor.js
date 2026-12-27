(async () => {
  const a = window.openstudio;
  const { store, actions, engine } = a;
  const log = [];
  const ok = (name, value, detail) => log.push((value ? 'ok ' : 'FAIL ') + name + (value ? '' : ' ' + JSON.stringify(detail)));
  const field = (name) => document.querySelector('.se-body [name="' + name + '"]');
  const q = (name) => document.querySelector('.sample-dialog ' + name);
  const button = (label) => [...document.querySelectorAll('.se-body button')].find((b) => b.textContent === label);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn) => { for (let i = 0; i < 150 && !fn(); i++) await sleep(20); return !!fn(); };
  const edit = (name, value) => { const el = field(name); el.value = value; el.dispatchEvent(new Event('change')); };
  const key = (target, key, mods = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...mods }));
  const { encodeWav } = await import('./src/audio/wav.js');
  const rate = engine.ctx.sampleRate;
  const source = new AudioBuffer({ numberOfChannels: 2, sampleRate: rate, length: rate * 2 });
  source.getChannelData(0).fill(0.125, rate / 2, rate);
  source.getChannelData(1).fill(-0.25, rate * 3 / 4, rate * 1.5);
  const id = store.addSample('Stereo test.wav', encodeWav(source), source);
  const ch = store.addChannel({ type: 'sampler', name: 'Stereo test', sampleId: id });
  Object.assign(ch.params, { start: 0.125, end: 0.75, reverse: true });
  actions.openChannelSettings(ch.id);
  const before = store.snapshot(), count = store.undoStack.length;

  const pending = actions.editSample(id, { kind: 'sampler', channel: ch.id });
  await until(() => q('.se-wave')?.clientWidth);
  const area = q('.modal-body');
  ok('controls fit the available width and height', area.clientWidth === area.scrollWidth && area.clientHeight === area.scrollHeight,
    [area.clientWidth, area.scrollWidth, area.clientHeight, area.scrollHeight]);
  ok('reversed trim is shown at the correct original coordinates', +field('start').value === 500 && +field('end').value === 1750 && field('reverse').checked);
  edit('units', 'frames');
  const wave = q('.se-wave');
  const capture = wave.setPointerCapture;
  wave.setPointerCapture = () => {};
  const pointer = (type, fraction, mods = {}) => {
    const r = wave.getBoundingClientRect();
    wave.dispatchEvent(new PointerEvent(type, { clientX: r.left + r.width * fraction, button: 0,
      pointerId: 7, bubbles: true, cancelable: true, ...mods }));
  };
  pointer('pointerdown', 0.4);
  pointer('pointermove', 0.71);
  pointer('pointerup', 0.75);
  ok('dragging a new selection uses the release position', Math.abs(+field('start').value - rate * 0.8) < rate / 100 &&
    Math.abs(+field('end').value - rate * 1.5) < rate / 100);
  const size = +field('end').value - +field('start').value;
  pointer('pointerdown', 0.5, { shiftKey: true });
  pointer('pointermove', 0.25, { shiftKey: true });
  pointer('pointerup', 0.25, { shiftKey: true });
  ok('moving the region preserves its exact length', +field('end').value - +field('start').value === size && +field('start').value < rate * 0.4);
  key(q('.se-play'), 'z', { ctrlKey: true });
  button('Selection').click();
  const start = +field('start').value;
  pointer('pointerdown', 0.35);
  pointer('pointermove', 0.45);
  pointer('pointercancel', 0.45);
  ok('cancelled gestures leave no partial selection at high zoom', +field('start').value === start && start > rate * 0.7);
  wave.setPointerCapture = capture;
  button('Select all').click();
  button('Trim silence').click();
  ok('trim takes both channels into account', +field('start').value === rate / 2 && +field('end').value === rate * 1.5);
  edit('channels', 'right');
  edit('fadeIn', 32);
  field('normalize').click();
  field('loop').click();
  button('Play edit').click();
  const playing = await until(() => !q('.se-playhead').hidden);
  ok('processing, audition and dialog undo are isolated from project history', playing && !a.transport.playing &&
    store.snapshot() === before && store.samples.size === 1 && store.undoStack.length === count);
  key(document.activeElement, 'Escape');
  await pending;
  ok('cancel removes a looped audition and leaves the source intact', !q('.se-wave') && store.snapshot() === before);

  const save = actions.editSample(id, { kind: 'sampler', channel: ch.id });
  await until(() => field('name'));
  edit('start', 500);
  edit('end', 1500);
  edit('fadeIn', 10);
  edit('channels', 'right');
  button('Create copy').click();
  const saved = await save;
  const next = store.samples.get(saved.sample);
  ok('publishing changes only the target, baking reversal and channel choice into the copy', next.buffer.length === rate &&
    next.buffer.numberOfChannels === 1 && next.buffer.getChannelData(0)[0] === 0 &&
    next.buffer.getChannelData(0)[1000] === -0.25 && !ch.params.reverse && ch.params.start === 0 && ch.params.end === 1 &&
    ch.sampleId === saved.sample && store.samples.get(id).buffer === source);
  const text = store.serialize();
  ok('one undo removes the sample and restores the sampler parameters', store.undo() && store.snapshot() === before && store.samples.size === 1);
  store.load(text);
  const restored = await engine.ensureSample(saved.sample);
  ok('float audio reopens with the same length and samples', restored?.length === rate && Math.abs(restored.getChannelData(0)[1000] + 0.25) < 1e-6);
  return log.join('\n');
})()
