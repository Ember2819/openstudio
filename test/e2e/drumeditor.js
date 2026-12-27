// Use the same keyboard, pointer, drop and MIDI paths as the drum editor.
(async () => {
  const a = window.openstudio;
  const { store, transport, input } = a;
  const w = a.wm.get('settings');
  const log = [];
  const ok = (what, value) => log.push((value ? 'ok ' : 'FAIL ') + what);
  const q = (s) => w.body.querySelector(s);
  const all = (s) => [...w.body.querySelectorAll(s)];
  const cell = (i) => q(`[data-pad="${i}"]`);
  const field = (name) => q(`[data-field="${name}"]`);
  const tab = (i) => all('.dp-tabs button')[i].click();
  const button = (label) => all('button').find((b) => b.textContent.trim() === label);
  const selected = () => q('.dp-cell[aria-pressed=true]');
  const key = (el, key, ctrlKey = false, type = 'keydown') => el.dispatchEvent(new KeyboardEvent(type, {
    key, code: key === ' ' ? 'Space' : key, ctrlKey, bubbles: true, cancelable: true,
  }));
  const set = (name, value) => {
    const ctrl = field(name);
    ctrl.value = String(value);
    ctrl.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const ch = await a.actions.addPads();
  const pads = () => store.channel(ch.id).pads;
  ok('opening a kit selects the channel and shows bank A with one pad in the Tab order',
    w.visible && store.selectedChannel === ch && all('.dp-cell').length === 16 && selected() === cell(0) &&
    all('.dp-cell').filter((b) => b.tabIndex >= 0).length === 1);
  ok('the first pad is below the last row', cell(0).getBoundingClientRect().y > cell(12).getBoundingClientRect().y);
  const played = [], released = [];
  const on = transport.recordNoteOn, off = transport.recordNoteOff;
  transport.recordNoteOn = (channel, pitch, v, key) => played.push({ channel, pitch, v, key });
  transport.recordNoteOff = (channel, pitch, key) => released.push({ channel, pitch, key });
  const hit = (i, pointerId, type = 'pointerdown', at = 0.5) => {
    const btn = cell(i);
    const capture = btn.setPointerCapture;
    btn.setPointerCapture = () => {}; // Synthetic contacts have no OS capture.
    const r = btn.getBoundingClientRect();
    btn.dispatchEvent(new PointerEvent(type, { pointerId, clientY: r.bottom - at * r.height, button: 0, bubbles: true, cancelable: true }));
    btn.setPointerCapture = capture;
  };
  hit(0, 7, 'pointerdown', 0.8);
  hit(2, 8, 'pointerdown', 0.25);
  hit(0, 7, 'pointercancel');
  ok('two fingers record different notes and velocities, releasing independently',
    played.length === 2 && played[0].pitch === 36 && played[0].v > 0.7 && played[1].pitch === 38 && played[1].v < 0.3 &&
    released.length === 1 && released[0].key === played[0].key && cell(2).classList.contains('held'));
  hit(2, 8, 'lostpointercapture');
  button('Full velocity').click();
  hit(6, 9, 'pointerdown', 0.1);
  w.hide();
  ok('full velocity overrides the strike height and hiding releases held keys',
    played[2].v === 1 && released.length === 3 && played.every((p, i) => released[i].key === p.key));
  a.actions.openChannelSettings(ch.id);
  key(selected(), 'ArrowUp');
  ok('up moves four pads toward the top and focuses the new pad', document.activeElement === cell(10) && selected() === cell(10));
  key(selected(), ' ');
  key(selected(), ' ', false, 'keyup');
  ok('space plays the focused pad without starting the transport', played[3].pitch === 46 && released.length === 4 && !transport.playing);
  key(selected(), 'c', true);
  key(selected(), 'PageDown');
  key(selected(), 'v', true);
  ok('paste preserves the destination key in bank B', selected() === cell(26) && pads()[26].layers[0].voice === 'openhat' && pads()[26].key === 62);
  key(selected(), 'Delete');
  ok('clear removes the sound but leaves its key assigned', !pads()[26].layers.length && pads()[26].key === 62);
  store.undo();
  ok('undo restores the sound and keeps the same bank and selection', pads()[26].layers.length === 1 && selected() === cell(26));
  set('key', 46);
  set('gate', 1);
  set('cut', 8);
  set('cutBy', 12);
  ok('editing key, gate and choke groups swaps occupied notes and keeps the new settings',
    pads()[10].key === 62 && pads()[26].key === 46 && pads()[26].gate && pads()[26].cut === 8 && pads()[26].cutBy === 12);

  const midi = (pitch) => {
    input.noteOn('m' + pitch, pitch, 0.75, 'midi:test:0');
    input.noteOff('m' + pitch);
  };
  field('learn').click();
  midi(110);
  ok('learn diverts the next MIDI strike without sounding or recording it', pads()[26].key === 110 && played.length === 4);
  tab(2);
  const before = store.undoStack.length;
  button('Learn bank').click();
  midi(61);
  midi(61);
  ok('duplicate keys do not advance bank learning', cell(17).classList.contains('learn'));
  key(document.body, 'Escape');
  ok('Escape drops the incomplete mapping without an undo entry', pads()[16].key === 52 && store.undoStack.length === before && !q('.dp-cell.learn'));
  button('Learn bank').click();
  for (let i = 0; i < 16; i++) midi(36 + i);
  ok('one undo entry captures a complete bank, including its displaced keys',
    pads().slice(16).every((p, i) => p.key === 36 + i) && new Set(pads().map((p) => p.key)).size === 32 &&
    store.undoStack.length === before + 1 && played.length === 4);
  store.undo();
  button('Learn bank').click();
  w.hide();
  midi(110);
  ok('hiding the editor releases MIDI capture', played.length === 5 && !q('.dp-cell.learn') && pads()[26].key === 110);
  a.actions.openChannelSettings(ch.id);
  const id = store.addSample('Take.wav', new ArrayBuffer(10), new AudioBuffer({ length: 2400, sampleRate: 24000, numberOfChannels: 1 }));
  const drop = async (index, shiftKey) => {
    const e = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(e, { shiftKey, dataTransfer: {
      files: [], types: ['text/openstudio-sample'], getData: (type) => type === 'text/openstudio-sample' ? String(id) : '',
    } });
    cell(index).dispatchEvent(e);
    await new Promise((resolve) => setTimeout(resolve, 10));
    return e.defaultPrevented;
  };
  const consumed = await drop(19, false);
  await drop(19, true);
  ok('a project drop replaces a pad and Shift-drop adds a layer without duplicating sample data', consumed &&
    pads()[19].layers.length === 2 && pads()[19].layers.every((l) => l.sampleId === id) && store.samples.size === 1);
  field('spread').click();
  set('min', 82);
  set('mode', 'cycle');
  field('reverse').click();
  ok('spread fills the whole velocity range and custom edits apply to the selected layer only',
    pads()[19].layers[0].max === 64 && !pads()[19].layers[0].reverse && pads()[19].layers[1].min === 82 &&
    pads()[19].layers[1].reverse && pads()[19].mode === 'cycle');
  const n = store.undoStack.length;
  const gain = field('gain');
  key(gain, 'ArrowDown');
  key(gain, 'ArrowDown');
  ok('layer knobs preserve focus and group key repeats', gain === field('gain') && pads()[19].layers[1].gain < 0.97 && store.undoStack.length === n + 1);
  field('remove').click();
  ok('removing the selected layer leaves the other layer editable', pads()[19].layers.length === 1 && +field('max').value === 64);
  tab(0);
  field('learn').click();
  store.selectChannel(store.project.channels[0].id);
  midi(53);
  ok('switching channels restores MIDI input on the selected instrument', played.at(-1).channel === store.selectedChannel && !q('.dp-root'));
  transport.recordNoteOn = on;
  transport.recordNoteOff = off;
  return log.join('\n');
})()
