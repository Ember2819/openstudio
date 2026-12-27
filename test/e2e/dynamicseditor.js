(async () => {
  const a = window.openstudio;
  const { runTool } = await import('./src/agent/index.js');
  const q = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const log = [];
  const check = (name, pass, extra) => log.push((pass ? 'ok ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(extra)));
  const settle = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const pressed = (sel) => q(sel).getAttribute('aria-pressed') === 'true';
  const params = () => a.store.project.mixer[0].fx[0].params;
  const win = a.effectWindow.win;
  const pointer = (type, x, y) => {
    const canvas = q('.dyn-graph'), r = canvas.getBoundingClientRect();
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(new PointerEvent(type, { pointerId: 11, bubbles: true, cancelable: true, button: 0, clientX: r.left + x, clientY: r.top + y }));
  };
  function move(dx, dy) {
    pointer('pointerdown', 160, 90);
    pointer('pointermove', 160 + dx / 2, 90 + dy / 2);
    pointer('pointerup', 160 + dx, 90 + dy);
  }
  a.actions.loadDemo();
  await runTool(a, 'set_effect', { type: 'compressor', track: 0, slot: 0, params: { threshold: -30, knee: 6 } });
  a.actions.openEffect(0, 0);
  win.el.classList.add('resizing');
  win.setRect(2, 2, 660, 450);
  await settle();
  const baseline = a.store.undoStack.length;
  move(0, -20);
  check('vertical drag edits the threshold in one undo step', params().threshold > -30 && params().threshold < -16 && a.store.undoStack.length === baseline + 1, params().threshold);
  a.store.undo();
  await settle();
  check('undo keeps the processor open and restores the threshold', params().threshold === -30 && pressed('.dyn-history'));
  q('.dyn-input').click();
  check('input and output history can be shown independently', !pressed('.dyn-input') && pressed('.dyn-output'));
  q('.dyn-input').click();
  a.transport.play();
  let peak = '';
  const limit = performance.now() + 2400;
  while (performance.now() < limit && !Number.isFinite(parseFloat(peak))) {
    await settle();
    peak = q('.dyn-output .dyn-value').textContent;
  }
  q('.dyn-freeze').click();
  await new Promise((done) => setTimeout(done, 170));
  check('freeze holds a measured peak while the clock runs', a.transport.playing && pressed('.dyn-freeze') &&
    Number.isFinite(parseFloat(peak)) && peak === q('.dyn-output .dyn-value').textContent, peak);
  q('.dyn-transfer').click();
  await settle();
  pointer('pointermove', 300, 100);
  await settle();
  check('the transfer overlay reads out steady input and output levels', pressed('.dyn-transfer') &&
    q('.dyn-tools .spec-readout').textContent.includes('dB out'));
  move(35, 0);
  check('horizontal drag adjusts the curve', params().threshold > -30 && params().threshold < -21, params().threshold);
  q('.dyn-graph').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  check('double-click resets just the threshold', params().threshold === -20 && params().knee === 6);
  a.transport.stop();
  for (const type of ['compressor', 'limiter']) {
    if (type === 'limiter') await runTool(a, 'set_effect', { type, track: 0, slot: 0, params: { softness: 0.5, ceiling: -5 } });
    for (const width of [380, 465, 535, 650]) {
      win.setRect(2, 2, width, 450);
      await settle();
      const root = q('.fxw-root');
      const bad = all('.dyn-knobs .mx-fx-param, .dyn-level').filter((el) => el.scrollWidth > el.clientWidth + 1);
      check(type + ' controls fit at ' + width + ' px', !bad.length && root.clientWidth === root.scrollWidth && root.scrollHeight === root.clientHeight,
        [bad.map((el) => el.textContent), root.scrollHeight, root.clientHeight]);
    }
  }
  move(0, 90);
  check('the limiter drag stops at the minimum ceiling', params().ceiling === -12 && params().softness === 0.5);
  q('.fxw-power').click();
  await settle();
  check('bypass removes readings without disabling edits', q('.dyn-tools .spec-readout').textContent === 'Bypassed' && q('.dyn-input .dyn-value').textContent === '—');
  win.hide();
  return log.join('\n');
})()
