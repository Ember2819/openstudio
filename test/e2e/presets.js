(async () => {
  const app = window.openstudio;
  const { store, actions, presets } = app;
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const q = (selector) => document.querySelector(selector);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const key = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const win = app.wm.get('settings');
  const synth = actions.addChannel('synth');
  synth.mixer = 23;
  store.currentPattern.notes[synth.id] = [{ s: 2, l: 4, p: 48, v: 1 }];
  actions.openChannelSettings(synth.id);
  const label = () => q('.cs-preset').textContent;
  const knob = q('.cs-param[data-param="cutoff"] .knob');
  ok('factory preset includes all its default controls', label() === 'Saw Lead');
  const before = JSON.stringify(synth.params), undo = store.undoStack.length;
  key(q('.cs-preset'), 'ArrowRight');
  ok('next sound keeps the channel and panel in place', label() !== 'Saw Lead' && synth.mixer === 23 &&
    store.undoStack.length === undo + 1 && knob.isConnected);
  q('.cs-previous').click();
  ok('previous restores all controls', label() === 'Saw Lead' && JSON.stringify(synth.params) === before);
  synth.params.noise = 0.182;
  store.emit('channelParams', synth.id);
  ok('edits to a default control update the preset label', label() === 'Custom');
  const project = store.snapshot();
  q('.cs-save').click();
  q('.modal input').value = 'Hollow test lead';
  q('.modal .primary').click();
  await wait(20);
  ok('saving publishes to the local Browser without changing the project', label() === 'Hollow test lead' &&
    presets.find('synth', 'Hollow test lead')?.params.noise === 0.182 && project === store.snapshot());
  const input = q('.br-search');
  input.value = 'Hollow test';
  input.dispatchEvent(new Event('input'));
  const item = q('.br-row:not(.folder)');
  ok('the saved patch appears in search without a restart', item?.draggable && item?.textContent === 'Hollow test lead');
  const dataTransfer = new DataTransfer();
  item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
  const drop = (ch, shiftKey) => q('.cr-row[data-ch="' + ch.id + '"]').dispatchEvent(new DragEvent('drop', {
    bubbles: true, cancelable: true, shiftKey, dataTransfer,
  }));
  q('.cs-next').click();
  const next = JSON.stringify(synth.params), history = store.undoStack.length;
  drop(store.project.channels[0], true);
  ok('an incompatible Shift-drop cannot replace a different instrument', store.undoStack.length === history);
  drop(synth, true);
  ok('a compatible Shift-drop changes only the sound', label() === 'Hollow test lead' && synth.mixer === 23 &&
    synth.params.noise === 0.182 && store.currentPattern.notes[synth.id][0].p === 48 && store.undoStack.length === history + 1);
  store.undo();
  const channel = store.channel(synth.id);
  ok('one undo restores the previous patch', JSON.stringify(channel.params) === next && presets.find('synth', 'Hollow test lead'));
  const n = store.project.channels.length;
  drop(channel, false);
  ok('dropping without Shift adds a new generator with its own parameters', store.project.channels.length === n + 1 &&
    store.selectedChannel.params.noise === 0.182 && store.selectedChannel.id !== synth.id);
  const loaded = store.selectedChannel;
  q('.cs-preset').click();
  const remove = [...document.querySelectorAll('.menu-item')].find((i) => i.textContent.includes('Delete “'));
  remove?.click();
  q('.modal .primary')?.click();
  await wait(20);
  ok('removing a preset leaves the loaded channel unchanged', !!remove && loaded.params.noise === 0.182 &&
    !presets.find('synth', 'Hollow test lead') && !q('.br-row[data-path^="sound:"]') &&
    !!q('.br-row[data-path="channel-' + loaded.id + '"]') && label() === 'Custom');
  const whole = actions.addInstrument({ name: 'Kit', bank: 128, program: 0, rootPitch: 36 });
  actions.openChannelSettings(whole.id);
  const program = whole.program;
  q('.cs-next').click();
  ok('stepping through whole kits changes programs without pinning one key', whole.program !== program &&
    whole.fixedKey == null && whole.rootPitch === 36);
  const piece = store.project.channels[0];
  actions.openChannelSettings(piece.id);
  const fixed = piece.fixedKey;
  q('.cs-next').click();
  ok('a fixed percussion channel steps through drum sounds', piece.fixedKey !== fixed && piece.fixedKey != null && piece.rootPitch === 60);
  win.el.classList.add('resizing');
  for (const ch of [piece, whole, loaded]) {
    actions.openChannelSettings(ch.id);
    win.setRect(0, 0, 420, 460);
    ok('the narrow window keeps preset arrows in reach on ' + ch.name, win.body.scrollWidth === win.body.clientWidth &&
      q('.cs-preset').clientWidth >= 56);
  }
  return log.join('\n');
})()
