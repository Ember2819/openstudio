(async () => {
  const a = window.openstudio, store = a.store;
  const { runTool } = await import('./src/agent/index.js');
  const log = [];
  const check = (name, ok) => log.push((ok ? 'ok ' : 'FAIL ') + name);
  const q = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const p = () => store.project.mixer[6].fx[1].params;
  const change = (params) => runTool(a, 'set_effect', { track: 6, slot: 1, type: 'delay', params });
  a.transport.setBpm(120);
  await change({ mode: 'ping-pong', sync: '1/8 dotted', time: 240, feedback: 0.4 });
  a.actions.openEffect(6, 1);
  await next();
  const shown = (key) => !!q('[data-param="' + key + '"]')?.clientWidth;
  const figure = () => q('.echo-graph');
  const time = () => q('.echo-ms').textContent;
  check('sync shows the sounding interval and hides the free parameter',
    time() === '375 ms' && !shown('time') && shown('sync') && q('.echo-tap').disabled);
  a.transport.setBpm(150);
  await next();
  check('project tempo changes during idle update the display', time() === '300 ms' && q('.echo-bpm').textContent === '150 BPM');
  await change({ sync: '1/4 triplet' });
  await next();
  check('MCP settings update the timing control and graph', time() === '266.7 ms' && figure().getAttribute('aria-label').includes('ping-pong') &&
    q('[data-param=sync] .dd').textContent === '1/4 triplet');
  const mode = (i) => all('.echo-source .btn')[i].click();
  mode(0);
  await next();
  check('Free restores the saved time', shown('time') && !shown('sync') && time() === '240 ms' && !q('.echo-tap').disabled);
  mode(1);
  check('Sync recalls the last division', p().sync === '1/4 triplet');
  mode(0);
  await next();

  const tap = q('.echo-tap');
  const history = () => store.undoStack.length;
  const first = history();
  let now = 100;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  try {
    tap.click();
    check('first tap prompts for the next without saving a change', tap.textContent === 'Tap again' && history() === first);
    now += 320; tap.click();
    now += 340; tap.click();
    check('tap averages successive intervals with one undo step', p().time === 330 && history() === first + 1);
  } finally { delete performance.now; }
  store.undo();
  await next();
  const pointer = (type, x, y) => {
    const el = figure();
    el.setPointerCapture = () => {};
    el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 9, button: 0, bubbles: true, cancelable: true }));
  };
  const mark = history();
  pointer('pointerdown', 100, 120);
  pointer('pointermove', 110, 100);
  pointer('pointerup', 130, 90);
  check('one drag adjusts time and feedback with one undo step', p().time > 280 && p().feedback === 0.6 && history() === mark + 1);
  store.undo();
  await next();
  check('undo restores both parameters after a graph edit', p().time === 240 && p().feedback === 0.4);
  mode(1);
  await next();
  const division = p().sync;
  pointer('pointerdown', 100, 120);
  pointer('pointerup', 124, 120);
  check('a synced horizontal drag changes the division without losing free time', p().sync !== division && p().time === 240 && p().feedback === 0.4);
  const win = a.effectWindow.win;
  win.el.classList.add('resizing');
  win.setRect(8, 5, 380, 385);
  await next();
  const root = q('.fxw-root');
  check('the minimum width keeps all four controls and the time ruler', root.scrollWidth === root.clientWidth &&
    root.scrollHeight === root.clientHeight && figure().clientWidth > 330 && shown('feedback') && shown('sync') && shown('mix') && shown('tone'));
  return log.join('\n');
})()
