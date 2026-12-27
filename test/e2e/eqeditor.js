// Exercise the same keyboard, drag and monitoring controls as the user.
// Pointer capture requires trusted events, so stub only that browser API.
(async () => {
  const a = window.openstudio, store = a.store;
  const { runTool } = await import('./src/agent/index.js');
  const log = [];
  const ok = (name, condition) => log.push((condition ? 'ok ' : 'FAIL ') + name);
  const q = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const key = (el, key, up = false) => el.dispatchEvent(new KeyboardEvent(up ? 'keyup' : 'keydown',
    { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true }));
  const menu = (label) => all('.menu-item').find((row) => row.querySelector('.m-label').textContent === label).click();
  const params = () => store.project.mixer[6].fx[1].params;
  const fx = () => a.engine.fxInstances.get('6:1').fx;
  const set = async (args) => {
    const result = await runTool(a, 'set_effect', { track: 6, slot: 1, ...args });
    if (!result.ok) throw new Error(result.error);
  };
  await set({ type: 'peq' });
  a.actions.openEffect(6, 1);
  const win = a.effectWindow.win;
  await settle();
  const tabs = all('.eq-tab');
  ok('one of seven bands is in the tab order', tabs.length === 7 && tabs.filter((el) => el.tabIndex === 0).length === 1 &&
    q('.eq-panel').getAttribute('aria-labelledby') === 'eq-band-4');
  tabs[3].focus();
  key(tabs[3], 'End');
  key(tabs[6], 'ArrowRight');
  ok('band selection wraps and brings its own controls into focus order', document.activeElement === tabs[0] &&
    tabs[0].tabIndex === 0 && !!q('.eq-panel [data-param=f1] .knob'));
  q('.eq-type').click();
  menu('Low cut');
  q('.eq-slope').click();
  menu('36 dB/oct');
  ok('cut controls take the place of gain', !q('.eq-bank [data-param=g1]') && params().type1 === 'highpass' && fx().params.slope1 === '36 dB/oct');
  q('.eq-enabled').click();
  ok('per-band bypass keeps the rest of the chain live', !params().enabled1 && !fx().params.enabled1 &&
    tabs[0].classList.contains('off') && q('.fxw-power').getAttribute('aria-pressed') === 'true');
  tabs[3].click();
  const gain = q('.eq-bank [data-param=g4] .knob');
  key(gain, 'ArrowUp');
  ok('keyboard gain editing applies to one band', params().g4 > 0 && params().g3 === 0 && fx().params.g4 === params().g4);
  await set({ params: { g4: 0, f4: 630, enabled1: true } });
  const canvas = () => q('.fxw-graph');
  win.el.classList.add('resizing');
  win.setRect(4, 4, 380, 480);
  await settle();
  const small = canvas().clientWidth;
  const root = q('.fxw-root');
  ok('narrow layout fits and the frequency readout follows an agent edit', root.scrollWidth === root.clientWidth &&
    root.scrollHeight === root.clientHeight && q('#eq-band-4 .eq-hz').textContent === '630 Hz');
  win.setRect(4, 4, 680, 480);
  await settle();
  win.el.classList.remove('resizing');
  ok('the graph resizes its drawing buffer too', canvas().clientWidth > small + 260 &&
    Math.abs(canvas().width - canvas().clientWidth * devicePixelRatio) <= 1);
  const point = (freq, db) => {
    const r = canvas().getBoundingClientRect();
    return {
      clientX: r.left + 35 + (r.width - 53) * Math.log(freq / 20) / Math.log(1000),
      clientY: r.top + 14 + (r.height - 38) * (18 - db) / 36,
    };
  };
  const pointer = (event, freq, gain, opt = {}, el = canvas()) => {
    el.setPointerCapture = () => {};
    el.dispatchEvent(new PointerEvent(event, { ...point(freq, gain), pointerId: 8, button: 0, bubbles: true, cancelable: true, ...opt }));
  };
  const history = () => store.undoStack.length;
  const before = history();
  pointer('pointerdown', 630, 0);
  pointer('pointermove', 950, 4);
  pointer('pointerup', 1160, 6);
  ok('a full drag includes the last sample and takes one undo step', Math.abs(params().f4 - 1160) < 18 && Math.abs(params().g4 - 6) < 0.3 && history() === before + 1);
  store.undo();
  await settle();
  ok('undo restores both values on the same band', params().g4 === 0 && params().f4 === 630 && !!q('.eq-bank [data-param=g4]'));
  pointer('pointerdown', 630, 0);
  pointer('pointerup', 1150, -5, { ctrlKey: true });
  ok('Ctrl holds frequency fixed', params().f4 === 630 && Math.abs(params().g4 + 5) < 0.3);
  canvas().dispatchEvent(new WheelEvent('wheel', { ...point(630, -5), deltaY: -1, bubbles: true, cancelable: true }));
  ok('wheel over the band changes Q', params().q4 > 1);
  canvas().dispatchEvent(new MouseEvent('dblclick', { ...point(630, -5), bubbles: true }));
  ok('double-click resets only this band', params().q4 === 1 && params().g4 === 0 && params().type1 === 'highpass');
  const calls = [];
  const effect = fx(), monitor = effect.audition.bind(effect);
  effect.audition = (values) => { calls.push(values); monitor(values); };
  const pressed = () => q('.eq-listen')?.getAttribute('aria-pressed') === 'true';
  const saved = JSON.stringify(params()), mark = history();
  pointer('pointerdown', 630, 0, { shiftKey: true });
  pointer('pointermove', 1540, 5, { shiftKey: true });
  ok('Shift sweep auditions the new frequency and bandwidth', pressed() && calls.at(-1)?.q > 1 && Math.abs(calls.at(-1)?.frequency - 1540) < 25);
  key(window, 'Shift', true);
  pointer('pointerup', 1700, 6);
  ok('releasing Shift ends the sweep and leaves the saved curve alone', calls.at(-1) === null && !pressed() && saved === JSON.stringify(params()) && history() === mark);
  const button = q('.eq-listen');
  button.focus();
  key(button, ' ');
  ok('Space isolates the chosen band while held', pressed() && calls.at(-1)?.frequency === 630 && !a.transport.playing);
  key(button, ' ', true);
  ok('Space keyup restores the full mix', !pressed() && calls.at(-1) === null);
  pointer('pointerdown', 630, 0, {}, button);
  pointer('pointercancel', 630, 0, {}, button);
  ok('pointer cancellation releases Listen', !pressed() && calls.at(-1) === null);
  key(button, 'Enter');
  window.dispatchEvent(new Event('blur'));
  ok('losing window focus ends audition', !pressed() && calls.at(-1) === null);
  key(button, 'Enter');
  win.hide();
  ok('closing the editor also ends audition', !pressed() && calls.at(-1) === null && history() === mark);
  win.show();
  await set({ on: false });
  ok('Listen is unavailable on a bypassed effect', q('.eq-listen').disabled);
  await set({ on: true });
  key(q('.eq-listen'), 'Enter');
  await set({ type: 'analyzer' });
  await settle();
  ok('replacing the effect drops the EQ overlay and releases the monitor', !q('.eq-tabs') && calls.at(-1) === null && !!canvas());
  const [hold, freeze] = all('.spec-tools .btn');
  hold.click(); freeze.click();
  pointer('pointermove', 1000, 0);
  await settle();
  ok('peak hold and freeze retain the analyser pitch readout', hold.getAttribute('aria-pressed') === 'true' &&
    freeze.getAttribute('aria-pressed') === 'true' && q('.spec-readout').textContent.includes('dBFS'));
  await set({ type: null });
  ok('removing the slot closes the analyser', !win.visible && !canvas());
  return log.join('\n');
})()
