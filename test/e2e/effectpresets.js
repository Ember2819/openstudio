(async () => {
  const a = window.openstudio, { store, effectPresets } = a;
  const { runTool } = await import('./src/agent/index.js');
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const q = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  const wait = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const key = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const track = 2;
  const slot = (k = 0) => store.project.mixer[track].fx[k];
  const first = () => q('.fx-compare .btn:first-child');
  const second = () => q('.fx-compare .btn:last-child');
  const label = () => q('.fx-program').textContent;
  store.project.selected.mixer = track;
  a.wm.get('mixer').show();
  store.emit('mixerSelection');
  await runTool(a, 'set_effect', { track, slot: 0, type: 'delay', wet: 0.55, params: { time: 213 } });
  await runTool(a, 'set_effect', { track, slot: 1, type: 'compressor' });
  a.actions.openEffect(track, 0);
  const win = a.effectWindow.win;
  ok('an edited effect starts as a custom A', first().getAttribute('aria-pressed') === 'true' && label() === 'Custom');
  const history = store.undoStack.length;
  second().click();
  ok('first B starts as a copy of A', slot().compare.active === 'B' && slot().compare.other.time === 213 && slot().params.time === 213);
  key(q('.fx-program'), 'ArrowRight');
  ok('next loads the first factory preset into B', label() === 'Slapback' && slot().params.time === 92 && slot().wet === 0.55 &&
    slot().compare.other.time === 213 && store.undoStack.length === history + 2);
  first().click();
  ok('return to A restores the original values in the live processor', label() === 'Custom' &&
    a.engine.fxInstances.get('2:0').fx.params.time === 213 && q('[data-param=time] .fxw-value').textContent === '213 ms');
  q('.fx-copy').click();
  ok('copy replaces only the inactive version', slot().compare.other.time === 213 && slot().compare.active === 'A');
  store.undo();
  ok('undo copy restores the inactive bank', slot().compare.other.time === 92);
  second().click();
  q('.fxw-reset').click();
  ok('reset acts on the selected bank', label() === 'Initial settings' && slot().compare.other.time === 213);
  first().click();
  const before = store.snapshot();
  const name = 'Twin echoes 213';
  q('.fx-save').click();
  q('.modal input').value = name;
  q('.modal .primary').click();
  await wait();
  ok('saving to the Browser leaves the project alone', !!effectPresets.find('delay', name) && label() === name && store.snapshot() === before);
  const search = q('.br-search');
  search.value = name;
  search.dispatchEvent(new Event('input'));
  const item = q('.br-row:not(.folder)');
  ok('saved effects appear in Browser search', item?.textContent === name && item.draggable);
  const dataTransfer = new DataTransfer();
  item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
  const drop = (k) => all('.mx-slot')[k].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  drop(1);
  ok('dropping on an unrelated effect preserves both slots', slot(1).type === 'compressor' && store.snapshot() === before);
  q('.fx-next').click();
  ok('stepping from a saved patch changes the sound', slot().params.time !== 213);
  drop(0);
  ok('a matching drop changes the active bank in place', slot().params.time === 213 && slot().wet === 0.55 && slot().compare.other.time === 340 && label() === name);
  drop(2);
  ok('a drop onto an empty slot adds a new instance', slot(2)?.params.time === 213 && !slot(2)?.compare && slot(2)?.params !== slot().params);
  await runTool(a, 'set_effect', { track, slot: 0, compare: 'B', preset: 'Dotted eighth' });
  ok('agent comparison updates both the preset and visible controls', label() === 'Dotted eighth' && second().getAttribute('aria-pressed') === 'true' &&
    !q('[data-param=sync]').hidden && q('[data-param=time]').hidden);
  first().click();
  q('.fx-program').click();
  all('.menu-item').find((el) => el.textContent.includes('Delete “')).click();
  q('.modal .primary').click();
  await wait();
  ok('removing a library entry leaves both copies playable', !effectPresets.find('delay', name) && slot().params.time === 213 && slot(2).params.time === 213 && label() === 'Custom');
  drop(1);
  drop(0);
  ok('a stale drag cannot replace an effect', slot(1).type === 'compressor' && slot().params.time === 213);
  win.el.classList.add('resizing');
  for (const width of [380, 530, 690]) {
    win.setRect(0, 0, width, 385);
    for (const bypass of [false, true]) {
      store.project.mixer[track].bypass = bypass;
      store.emit('mixer');
      const header = q('.fxw-head');
      ok('preset and A/B controls fit at ' + width + (bypass ? ' when bypassed' : ''), header.scrollWidth === header.clientWidth &&
        q('.fx-program').clientWidth >= 60 && !!first().clientWidth && !!second().clientWidth);
    }
  }
  return log.join('\n');
})()
