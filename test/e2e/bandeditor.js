(async () => {
  const a = window.openstudio, { store } = a;
  const { runTool } = await import('./src/agent/index.js');
  const q = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const log = [];
  const ok = (msg, passed, extra) => log.push((passed ? 'ok ' : 'FAIL ') + msg + (passed ? '' : ' ' + JSON.stringify(extra)));
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const key = (el, key, up = false) => el.dispatchEvent(new KeyboardEvent(up ? 'keyup' : 'keydown',
    { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true }));
  const menu = (text) => all('.menu-item').find((row) => row.querySelector('.m-label').textContent === text).click();
  const p = () => store.project.mixer[1].fx[2].params;
  const fx = () => a.engine.fxInstances.get('1:2').fx;
  const set = async (edit) => {
    const result = await runTool(a, 'set_effect', { track: 1, slot: 2, ...edit });
    if (!result.ok) throw new Error(result.error);
  };
  await set({ type: 'multiband', wet: 0.35, params: { threshold: -18, attack: 0.017, ratio: 2.5 } });
  a.actions.openEffect(1, 2);
  const win = a.effectWindow.win;
  await settle();
  const tabs = all('.mb-tab');
  ok('three live bands and a single keyboard tab stop', tabs.length === 3 && tabs.filter((t) => t.tabIndex === 0).length === 1 &&
    all('.mb-meter').length === 3 && !!q('.mb-knobs [data-param=threshold]'));
  key(tabs[0], 'ArrowLeft');
  ok('left from Low wraps to High', document.activeElement === tabs[2] && !!q('.mb-knobs [data-param=high]'));
  const before = store.undoStack.length;
  q('.mb-link').click();
  ok('separating High copies the active settings in one edit', !p().highLinked && p().highThreshold === -18 && p().highRatio === 2.5 &&
    p().highAttack === 0.017 && store.undoStack.length === before + 1 && fx().dynamics[2].threshold.value === -18);
  key(q('[data-param=highThreshold] .knob'), 'ArrowUp');
  ok('independent edits leave the other bands alone', p().highThreshold > -18 && fx().dynamics[2].threshold.value > -18 &&
    p().threshold === -18 && fx().dynamics[1].threshold.value === -18);
  await set({ params: { threshold: -36 } });
  ok('an external edit follows the link switches', fx().dynamics[0].threshold.value === -36 && fx().dynamics[2].threshold.value > -18);
  q('.mb-mode').click();
  menu('Mute');
  ok('mode changes apply to just the selected band', p().highMode === 'mute' && fx().params.midMode === 'compress');
  const saved = store.serialize();
  const listen = q('.mb-listen'), calls = [], monitor = fx().audition;
  fx().audition = (value) => { calls.push(value); monitor(value); };
  listen.focus();
  key(listen, ' ');
  ok('listen temporarily isolates a muted band', calls.at(-1) === 'high' && listen.getAttribute('aria-pressed') === 'true' && !a.transport.playing);
  key(listen, ' ', true);
  ok('keyup restores playback without a project change', calls.at(-1) === null && saved === store.serialize());
  key(listen, 'Enter');
  window.dispatchEvent(new Event('blur'));
  ok('losing focus releases monitoring', calls.at(-1) === null && listen.getAttribute('aria-pressed') === 'false');
  const pointer = (type, hz, height = 0.35) => {
    const canvas = q('.fxw-graph'), r = canvas.getBoundingClientRect();
    const max = Math.min(20000, a.engine.ctx.sampleRate / 2);
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 9, cancelable: true, bubbles: true, button: 0,
      clientX: r.left + 35 + (r.width - 53) * Math.log(hz / 20) / Math.log(max / 20),
      clientY: r.top + 14 + (r.height - 38) * height,
    }));
  };
  const mark = store.undoStack.length;
  pointer('pointerdown', 200);
  pointer('pointermove', 310);
  pointer('pointerup', 442);
  ok('one undo step includes the last crossover drag position', Math.abs(p().lowX - 442) < 8 && fx().params.lowX === p().lowX && store.undoStack.length === mark + 1);
  store.undo();
  await settle();
  ok('undo keeps the same band selected', p().lowX === 200 && q('#mb-high').tabIndex === 0 && q('.mb-mode span').textContent === 'Mute');
  await set({ params: { lowX: 1000, highX: 1000 } });
  pointer('pointerdown', 1000, 0.64);
  pointer('pointerup', 5000, 0.64);
  ok('coincident crossover handles can be separated', p().lowX === 1000 && Math.abs(p().highX - 5000) < 90);
  pointer('pointerdown', 2000);
  ok('clicking the spectrum selects the corresponding band', q('#mb-mid').tabIndex === 0 && !!q('[data-param=mid]'));
  win.el.classList.add('resizing');
  for (const width of [380, 450, 525, 540, 660, 685, 730]) {
    win.setRect(2, 2, width, 480);
    await settle();
    const root = q('.fxw-root');
    const bad = all('.mb-knobs .mx-fx-param, .mb-mode-block, .mb-tab, .mb-tools').filter((el) => el.scrollWidth > el.clientWidth + 1);
    ok('all controls fit at ' + width + ' px', !bad.length && root.scrollWidth === root.clientWidth && root.scrollHeight === root.clientHeight,
      [bad.map((el) => el.textContent), root.clientHeight, root.scrollHeight]);
  }
  await set({ type: 'peq' });
  ok('a different editor opens on its own default band', q('#eq-band-4')?.tabIndex === 0 && !q('.mb-tab'));
  await set({ type: null });
  ok('removing the processor cleans up its graph', !win.visible && !q('.fxw-graph'));
  return log.join('\n');
})()
