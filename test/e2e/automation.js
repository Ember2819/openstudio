(async () => {
  const a = window.openstudio, s = a.store;
  const log = [];
  const ok = (name, result) => log.push((result ? 'ok ' : 'FAIL ') + name);
  const settle = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const target = { kind: 'tempo' }, len = 2 ** 31 - 1;
  const long = s.addAutomation({ name: 'Long ramp', target, len, value: 0.5 });
  long.points[1].y = 0.7;
  const win = a.wm.get('automation');
  const el = (selector) => win.body.querySelector(selector);
  const canvas = el('.ae-canvas');
  const ctx = canvas.getContext('2d');
  const original = ctx.lineTo;
  let lines = 0;
  ctx.lineTo = function (...args) {
    if (++lines > 100000) throw new Error('Automation grid is drawing offscreen lines.');
    return original.apply(this, args);
  };
  a.actions.openAutomation(long.id);
  await settle();
  ctx.lineTo = original;
  ok('even a two-billion-step curve draws a bounded number of lines', canvas.clientWidth > 10 && lines > 0 && lines < 100000);
  s.resetToDefault();
  await settle();
  ok('changing the song closes the old curve', !win.visible);
  {
    const mixer = { kind: 'mixer', track: 2, param: 'vol' };
    s.project.loop = { start: 5.75, end: 11 };
    const placed = a.actions.createAutomation(mixer);
    await settle();
    const id = placed.autoId;
    ok('creating across the ruler range uses its exact boundaries', placed.start === 5.75 && placed.len === 5.25 &&
      s.automation(id).len === placed.len && s.automation(id).points[0].y === 0.8);
    win.hide();
    const grid = a.wm.get('playlist').body.querySelector('.pr-scroller');
    const root = grid.closest('.pr-root');
    root.focus();
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    await settle();
    ok('removing the selected placement keeps its source curve', !s.project.playlist.clips.length && !!s.automation(id));
    const search = document.querySelector('.br-search');
    search.value = 'Insert 2 Volume';
    search.dispatchEvent(new Event('input'));
    const row = document.querySelector('[data-path="automation-' + id + '"]');
    ok('a curve with no clips is still in the project browser', row?.draggable);
    const dataTransfer = new DataTransfer();
    row?.dispatchEvent(new DragEvent('dragstart', { dataTransfer, bubbles: true }));
    const rect = grid.getBoundingClientRect();
    grid.dispatchEvent(new DragEvent('drop', { dataTransfer, clientX: rect.left + 8, clientY: rect.top + 10, bubbles: true, cancelable: true }));
    await settle();
    ok('dropping the curve back shares its existing source', s.project.automations.length === 1 &&
      s.project.playlist.clips[0]?.autoId === id && s.project.playlist.clips[0].len === 5.25);
    s.undo();
    await settle();
    ok('one undo removes just the new placement', !s.project.playlist.clips.length && !!s.automation(id));
    const current = document.querySelector('[data-path="automation-' + id + '"]');
    current?.dispatchEvent(new MouseEvent('dblclick'));
    await settle();
    ok('the curve opens directly from the browser', win.visible);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    s.resetToDefault();
    s.addClip({ track: 1, type: 'pattern', pat: s.currentPattern.id, start: 4, len: 20.5 });
    const song = a.actions.createAutomation(mixer);
    ok('without a time selection automation covers the whole arrangement', song.start === 0 && song.len === 24.5);
    s.undo();
    ok('one undo removes both the curve and its first placement', s.project.automations.length === 0 && s.project.playlist.clips.length === 1);
    s.resetToDefault();
  }
  const { Store } = await import('./src/state.js');
  const { curveAt } = await import('./src/automation.js');
  const { faderToGain } = await import('./src/util.js');
  const { renderSteps } = await import('./src/audio/render.js');
  const rate = 48000;
  const project = new Store();
  project.project.mode = 'song';
  project.project.bpm = 120;
  const flat = new AudioBuffer({ length: rate, sampleRate: rate });
  flat.getChannelData(0).fill(0.125);
  const sampleId = project.addSample('Reference', new ArrayBuffer(4), flat);
  project.project.playlist.tracks[0].mixer = 2;
  project.addClip({ type: 'audio', sampleId, start: 0, track: 0, len: 8 });
  const control = project.addAutomation({ name: 'Level', target: { kind: 'mixer', track: 2, param: 'vol' }, len: 2, value: 0 });
  project.addClip({ type: 'auto', autoId: control.id, track: 1, start: 1.125, offset: 0.0625, len: 1.75 });
  for (const curve of ['linear', 'smooth', 'sine', 'stairs', 'smoothStairs', 'pulse', 'wave']) {
    const shape = ['linear', 'smooth', 'sine'].includes(curve) ? { tension: 0.7 } : { cycles: 3 };
    control.points = [{ x: 0, y: 0.15, curve, ...shape }, { x: 2, y: 0.85 }];
    project.emit('playlist');
    const output = await renderSteps(project, 4, { sampleRate: rate, tail: 0, configure: (engine) => engine.bypassLimiter() });
    let error = 0, where = 0;
    const data = output.getChannelData(0);
    for (let i = 7000; i < 17800; i++) {
      const x = Math.min(1.75, i / 6000 - 1.125) + 0.0625;
      const level = faderToGain(curveAt(control.points, x));
      // Compare jumps away from their exact sample-rounding boundary.
      if (Math.abs(level - faderToGain(curveAt(control.points, x - 2 / 6000))) > 0.02 ||
          Math.abs(level - faderToGain(curveAt(control.points, x + 2 / 6000))) > 0.02) continue;
      const diff = Math.abs(data[i] * 8 - level);
      if (error < diff) { error = diff; where = i; }
    }
    ok(curve + ' matches the drawn mixer curve after a fractional trim, error ' + error.toFixed(5) + ' at ' + where, error < 0.006);
  }
  {
    const { transport, engine } = a;
    const target = { kind: 'mixer', track: 1, param: 'pan' };
    const movement = s.addAutomation({ name: 'Pan', target, len: 16, value: 0.75 });
    const clip = s.addClip({ type: 'auto', autoId: movement.id, track: 0, start: 0, len: 16 });
    s.emit('playlist');
    transport.setMode('song');
    engine.ensure();
    const pan = engine.track(1).pan.pan;
    // Also exercise a recreated AudioParam without its old WeakMap key.
    engine.levels.delete(pan);
    const waitFor = async (value) => {
      for (let i = 0; i < 120 && Math.abs(pan.value - value) > 1e-4; i++) await new Promise((done) => setTimeout(done, 10));
      return Math.abs(pan.value - value) <= 1e-4;
    };
    transport.play();
    try {
      ok('live automation drives the mixer', await waitFor(0.5));
      clip.mute = true;
      s.emit('playlist');
      ok('muting restores the base pan during playback', await waitFor(0));
      clip.mute = false;
      movement.points.forEach((pt) => { pt.y = 0.25; });
      s.emit('playlist');
      ok('unmuting follows the new curve while playing', await waitFor(-0.5));
      engine.levels.delete(pan);
    } finally { transport.stop(); }
    ok('stopping restores the saved setting', await waitFor(0));
  }
  return log.join('\n');
})()
