(async () => {
  const a = window.openstudio, s = a.store, log = [];
  const ok = (name, pass) => log.push((pass ? 'ok ' : 'FAIL ') + name);
  const q = (selector) => document.querySelector(selector);
  const field = () => q('.mx-chooser input');
  const row = () => document.getElementById(field().getAttribute('aria-activedescendant'));
  const key = (key, opts) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true, ...opts,
  }));
  const filter = (value) => {
    field().value = value;
    field().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const choose = async (value) => {
    filter(value);
    key('Enter');
    await Promise.resolve();
  };
  const mx = (i) => s.project.mixer[i];
  const focus = () => s.project.selected.mixer;
  const settle = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const mixer = a.wm.get('mixer');
  mixer.show();
  key('g', { ctrlKey: true });
  ok('mixer Ctrl+G opens the picker with focus on a named field', field() && document.activeElement === field() &&
    row()?.dataset.track === '0' && row().getAttribute('aria-setsize') === '501');
  key('End');
  await settle();
  ok('End reaches the last choice using a small active list', row()?.dataset.track === '500' &&
    document.querySelectorAll('.mx-choice').length < 20 &&
    row().getBoundingClientRect().bottom <= q('.mx-choices').getBoundingClientRect().bottom + 1);
  key('PageUp');
  ok('PageUp moves by more than a row', +row().dataset.track < 499);
  filter('not-found');
  key('Enter');
  ok('empty results make Enter harmless', !row() && focus() === 0 && document.activeElement === field());
  await choose('kick');
  ok('a channel name finds an auto-labeled strip and returns keyboard focus', focus() === 1 &&
    document.activeElement === q('.mx-strip.current .mx-name'));
  mx(9).sends[1] = 0.6;
  mx(500).name = 'Vocal space';
  s.emit('mixer');
  q('.mx-send-add').click();
  filter('9');
  ok('an upstream bus and the source are excluded', row().dataset.track !== '9');
  filter('1');
  ok('the source cannot send to itself', row().dataset.track !== '1');
  await choose('space');
  ok('the search can create a send to insert 500', mx(1).sends[500] === 0.8 && focus() === 1);
  q('.mx-pick').click();
  await choose('fx500');
  ok('a numeric jump reaches a renamed bus', focus() === 500 && !!q('.mx-strip.current[data-track="500"]'));
  const { runTool } = await import('./src/agent/index.js');
  const call = async (name, args) => {
    const r = await runTool(a, name, args);
    if (!r.ok) throw new Error(r.error);
  };
  await call('set_effect', { type: 'sidechain', track: 500, params: { source: 3 } });
  q('.mx-slot-edit').click();
  q('.fxw-root [data-param=source] .dd').click();
  await choose('clap');
  ok('the live sidechain follows the chosen key', mx(500).fx[0].params.source === 2);
  a.effectWindow.win.hide();
  mixer.hide();
  a.wm.get('rack').show();
  const kick = () => q('.cr-row[data-ch="1"] .cr-mix');
  kick().click();
  await choose('500');
  ok('rack output uses the same picker', s.channel(1).mixer === 500 && kick().textContent === '500');
  kick().click();
  filter('3');
  await call('update_channel', { channel: 1, mixer: 4 });
  key('Enter');
  await settle();
  ok('a pending route cannot overwrite an agent edit', s.channel(1).mixer === 4 && !field());

  a.wm.get('playlist').show();
  await call('update_playlist_track', { track: 0, mixer: 10 });
  const route = q('.pl-head[data-track="0"] .pl-route');
  route.click();
  await choose('vocal');
  ok('Playlist routes audio by the bus name', s.project.playlist.tracks[0].mixer === 500 && route.textContent === 'FX 500');
  const ch = await a.actions.addPads();
  const pad = () => q('.dp-field [data-field=mixer]');
  pad().click();
  await choose('500');
  ok('pad output accepts a separate insert', s.channel(ch.id).pads[0].mixer === 500);
  pad().click();
  await choose('kit');
  ok('Follow kit clears the override', s.channel(ch.id).pads[0].mixer == null);
  return log.join('\n');
})()
