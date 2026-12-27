// Edit stacked samples in the desktop UI and prove the preview never changes project state.
(async () => {
  const a = window.openstudio;
  const { store, actions } = a;
  const log = [];
  const ok = (what, pass, detail) => log.push((pass ? 'ok ' : 'FAIL ') + what + (pass ? '' : ' ' + JSON.stringify(detail)));
  const get = (s) => document.querySelector(s);
  const q = (s) => get('.zone-dialog ' + s);
  const field = (name) => q('[name=' + name + ']');
  const click = (action) => q('[data-action=' + action + ']').click();
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
  const sample = (name) => store.addSample(name, new ArrayBuffer(8), new AudioBuffer({ length: 8000, sampleRate: 16000 }));
  const aId = sample('Keys low.wav'), bId = sample('Keys high.wav');
  const ch = store.addChannel({ type: 'sampler', name: 'Keys', sampleId: aId });
  const base = { root: 60, lo: 48, hi: 71 };
  ch.zones = [{ ...base, sampleId: aId, vhi: 63 / 127 }, { ...base, sampleId: bId, vlo: 64 / 127 }];
  actions.openChannelSettings(ch.id);
  await wait(75);
  const strip = get('.cs-keymap');
  const open = () => get('.cs-map').click();
  const apply = () => q('.btn.primary').click();
  const cancel = () => q('.modal-buttons .btn:not(.primary)').click();
  const key = (el, key, opts = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...opts }));
  const send = (el, type, key, velocity, keyboard = false) => {
    const small = el === strip;
    const r = el.getBoundingClientRect();
    const left = small ? 0 : 31, grid = el.clientHeight - (small ? 10 : 46);
    const x = r.left + el.clientLeft + left + (key + 0.5) / 128 * (el.clientWidth - left);
    const y = r.top + el.clientTop + (keyboard ? grid + 8 : (127.5 - velocity) * grid / 128);
    el.dispatchEvent(new PointerEvent(type, { pointerId: 2, bubbles: true, cancelable: true, clientX: x, clientY: y,
      button: type === 'contextmenu' ? 2 : 0 }));
  };
  let preview;
  const original = a.engine.preview.bind(a.engine);
  a.engine.preview = (spec, note, velocity) => { preview = [spec.zones, note, velocity]; };
  const before = store.snapshot(), n = store.undoStack.length;
  send(strip, 'pointerdown', 127, 100);
  ok('the compact sampler strip reaches G10', preview?.[1] === 127, preview);
  send(strip, 'contextmenu', 58, 89);
  ok('a context click finds the high-velocity sample at an overlapping key', Number(field('sample').value) === bId);
  click('solo');
  ok('audition one layer by its own root', preview[0].length === 1 && preview[0][0].sampleId === bId && preview[1] === 60);
  click('duplicate');
  click('split');
  const list = () => Array.from(q('.zm-list').children);
  ok('split 3 layers in one local edit', list().length === 3 && field('vlo').value === '85' && field('vhi').value === '127');
  click('undo');
  ok('local undo recovers an overlapping zone', list().length === 3 && field('vlo').value === '64');
  click('redo');
  key(q('.zm-map'), 'Home');
  key(q('.zm-map'), 'r');
  ok('the keyboard cursor sets the root', field('root').value === 'C0');
  cancel();
  await wait();
  ok('cancel rolls back the preview without touching the project undo stack', store.snapshot() === before && store.undoStack.length === n);

  open();
  const canvas = q('.zm-map');
  canvas.setPointerCapture = () => {};
  send(canvas, 'pointerdown', 60, 30);
  send(canvas, 'pointerup', 66, 40);
  ok('a fast diagonal drag moves the box but preserves the recorded pitch', field('lo').value === 'F#4' &&
    field('hi').value === 'F6' && field('vlo').value === '10' && field('root').value === 'C5',
  ['lo', 'hi', 'vlo', 'root'].map((k) => field(k).value));
  send(canvas, 'contextmenu', 127, 0, true);
  ok('right-click on the keyboard sets G10', field('root').value === 'G10');
  click('play');
  ok('the whole map audition uses the edited root but leaves the original untouched',
    preview[0].length === 2 && preview[0][0].root === 127 && store.snapshot() === before);
  const type = (name, value) => {
    field(name).value = value;
    field(name).dispatchEvent(new Event('change', { bubbles: true }));
  };
  type('root', 'H2');
  ok('the editor refuses malformed note labels', q('.btn.primary').disabled && q('.zm-status').classList.contains('warning'));
  type('root', 'Gb5');
  type('vlo', '90');
  ok('reversed velocity limits do not apply', q('.btn.primary').disabled);
  type('vlo', '34');
  ok('exact entries accept flats and recover after a validation error', field('root').value === 'F#5' && !q('.btn.primary').disabled);
  click('duplicate');
  type('sample', String(bId));
  ok('the selected sample changes without replacing its neighbour', list().length === 3 && list()[1].title === 'Keys high.wav' && list()[0].title === 'Keys low.wav');
  click('remove');
  apply();
  await wait();
  a.engine.preview = original;
  ok('apply commits the changes in one undo step', ch.zones[0].root === 66 && ch.zones[0].vlo === 34 / 127 &&
    ch.zones[0].lo === 54 && ch.zones.length === 2 && store.undoStack.length === n + 1, ch.zones);
  ok('undo restores the original samples and ranges', store.undo() && store.snapshot() === before);

  open();
  click('duplicate');
  store.channel(ch.id).zones[0].lo = 5;
  apply();
  await wait();
  ok('an intervening map edit is never overwritten', q('.zm-status.warning') && store.channel(ch.id).zones.length === 2 && store.channel(ch.id).zones[0].lo === 5);
  cancel();
  return log.join('\n');
})()
