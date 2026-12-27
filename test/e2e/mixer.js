// Use real, focusable WebKit controls. The Node suite separately checks
// undo coalescing, incremental DOM writes and meter drawing costs.
(async () => {
  const a = window.openstudio, s = a.store, win = a.wm.get('mixer');
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const q = (selector) => document.querySelector(selector);
  const list = (selector) => [...document.querySelectorAll(selector)];
  const strip = (i, child = '') => q('.mx-strip[data-track="' + i + '"] ' + child);
  const mx = (i) => s.project.mixer[i];
  const key = (el, key, opts = {}) => el.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, bubbles: true, cancelable: true, ...opts,
  }));
  const click = (el, opts = {}) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...opts }));
  const enter = (value) => {
    const field = q('.modal input');
    field.value = String(value);
    click(q('.modal .btn.primary'));
  };
  const selected = () => list('.mx-strip.selected').map((el) => Number(el.dataset.track)).join(',');
  const { runTool } = await import('./src/agent/index.js');
  const call = async (name, args) => {
    const result = await runTool(a, name, args);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  win.show();
  ok('keyboard focus starts on master with no solo control', document.activeElement === strip(0, '.mx-name') && !strip(0, '.solo'));
  key(document.activeElement, 'ArrowRight');
  ok('keyboard selection moves focus with the header', s.project.selected.mixer === 1 && document.activeElement === strip(1, '.mx-name'));
  key(document.activeElement, 'ArrowRight', { shiftKey: true });
  click(strip(4, '.mx-name'), { ctrlKey: true, shiftKey: true });
  ok('range selection and toggle work together', selected() === '1,2,4');
  click(strip(2, '.mute'));
  ok('one mute silences the selection', mx(1).mute && mx(2).mute && !mx(3).mute && mx(4).mute);
  s.undo();
  ok('undo keeps the selection in the active project', !mx(1).mute && selected() === '1,2,4');
  key(strip(4, '.mx-fader'), 'ArrowDown');
  ok('temporary links adjust the selected faders', mx(1).vol === 0.79 && mx(3).vol === 0.8 && mx(4).vol === 0.79);
  click(strip(4, '.mx-db'), { altKey: true });
  enter(-6);
  ok('typing a dB level with Alt isolates one fader', strip(4, '.mx-db').textContent === '-6.0' && mx(2).vol === 0.79);
  click(strip(5, '.mx-output'), { shiftKey: true });
  ok('the bus switch routes sources without selecting the destination', selected() === '1,2,4' && mx(4).sends[5] === 0.8 &&
    mx(1).master === false && mx(2).master === false && !mx(3).sends[5]);
  click(strip(4, '.mx-name'));
  click(q('.mx-sends .mx-level'));
  enter(-9);
  ok('the send reads back its exact gain', q('.mx-sends .mx-level').textContent === '-9.0 dB');
  click(strip(5, '.mx-name'));
  ok('receives point back to all three senders', list('.mx-source').length === 3);
  click(q('.mx-source'));
  ok('clicking a receive returns to its source', s.project.selected.mixer === 1);
  const name = strip(1, '.mx-name');
  key(name, 'F2');
  click(list('.mx-swatch')[2]);
  enter('Rhythm');
  ok('rename and color apply together', mx(1).name === 'Rhythm' && mx(1).color && strip(1, '.mx-label').textContent === 'Rhythm');
  await call('set_effect', { type: 'delay', track: 1, slot: 0, wet: 0.35 });
  ok('a new slot shows its blend', q('.mx-slot .mx-level').textContent === '35%');
  const knob = q('.mx-slot .knob');
  key(knob, 'ArrowUp');
  ok('blend changes keep the knob mounted', mx(1).fx[0].wet === 0.36 && knob === q('.mx-slot .knob'));
  click(q('.mx-slot .mx-level'));
  enter(72.5);
  ok('blend supports fractional percentages', mx(1).fx[0].wet === 0.725);
  click(q('.mx-slot-edit'));
  const fx = () => q('.fxw-root');
  ok('effect window shows numeric readouts', fx().querySelector('[data-param=time] .fxw-value').textContent === '340 ms');
  click(fx().querySelector('[data-param=time] .fxw-value'));
  enter(375);
  await Promise.resolve();
  ok('effect entry works in the displayed unit', mx(1).fx[0].params.time === 375);
  await call('set_effect', { track: 1, slot: 0, on: false, params: { time: 210, mode: 'ping-pong' } });
  ok('editor follows agent changes to switches, choices and values', q('.fxw-power').textContent === 'Off' &&
    fx().querySelector('[data-param=mode] .dd').textContent === 'ping-pong' && fx().querySelector('[data-param=time] .fxw-value').textContent === '210 ms');
  s.undo();
  click(q('.fxw-power'));
  ok('after undo a power toggle still edits the live project', !mx(1).fx[0].on && !q('.mx-slot .led').classList.contains('on'));
  click(strip(1, '.mx-fx-toggle'));
  ok('chain override is visible in the editor', mx(1).bypass && !q('.fxw-bypass').hidden);
  click(q('.fxw-bypass'));
  ok('enabling the chain keeps the individual slot off', !mx(1).bypass && !mx(1).fx[0].on);
  key(name, 'ArrowRight', { altKey: true });
  ok('Alt+Right carries the routing, editor and selection ' + JSON.stringify([
    s.project.selected.mixer, selected(), mx(2).name, a.effectWindow.current(), mx(2).sends, mx(1).sends]), s.project.selected.mixer === 2 && mx(2).name === 'Rhythm' &&
    a.effectWindow.current()?.track === 2 && mx(2).sends[5] === 0.8);
  s.undo();
  ok('undo carries the open effect back', a.effectWindow.current()?.track === 1 && q('.fxw-track').textContent.includes('Rhythm'));
  a.effectWindow.win.hide();
  key(name, 'End');
  ok('End selects and reveals the last insert', s.project.selected.mixer === 125 &&
    strip(125).getBoundingClientRect().right <= q('.mx-scroll').getBoundingClientRect().right + 1);
  key(strip(125, '.mx-name'), 'l', { ctrlKey: true });
  ok('Ctrl+L routes the selected channel to the focused strip', s.selectedChannel.mixer === 125);
  click(list('.mx-toggle')[0]);
  ok('Used keeps named tracks, buses and selected channels', !strip(1).hidden && !strip(5).hidden && !strip(125).hidden && strip(7).hidden);
  key(strip(125, '.mx-name'), 'a', { ctrlKey: true });
  ok('Ctrl+A respects the used filter', selected() === '1,2,3,4,5,125');
  key(strip(125, '.mx-name'), 'Escape');
  ok('Escape returns to just the current insert', selected() === '125');
  click(strip(1, '.mx-name'));
  win.el.classList.add('resizing');
  const overflow = [];
  const rack = q('.mx-fx');
  for (const theme of ['studio', 'paper']) {
    (await import('./src/theme.js')).appearance.setTheme(theme);
    for (const compact of [false, true]) {
      const toggle = list('.mx-toggle')[1];
      if ((toggle.getAttribute('aria-pressed') === 'true') !== compact) click(toggle);
      for (const w of [520, 541, 620, 654, 655, 685, 720, 768, 900, 1024, 1366, 1800]) {
        for (const h of [330, 368, 442, 475, 593, 700]) {
          win.setRect(0, 0, w, h);
          const tools = q('.mx-tools');
          const bar = strip(1);
          if (tools.scrollWidth > tools.clientWidth + 1 || bar.scrollHeight > bar.clientHeight + 1 ||
              rack.scrollWidth > rack.clientWidth + 1 || strip(1, '.mx-fader').clientHeight < 80 ||
              strip(1, '.mx-output').getBoundingClientRect().bottom > win.body.getBoundingClientRect().bottom)
            overflow.push([theme, w, h, compact]);
        }
      }
    }
  }
  ok('288 mixer layouts fit the toolbar, faders and outputs ' + JSON.stringify(overflow.slice(0, 3)), !overflow.length);
  win.el.classList.remove('resizing');
  win.setRect(0, 0, 520, 330);
  click(list('.mx-toggle')[2]);
  ok('hiding the rack makes room for strips', !rack.clientWidth);
  click(list('.mx-toggle')[2]);
  ok('the rack returns with its effect controls intact', rack.clientWidth > 0 && q('.mx-slot .mx-level'));
  return log.join('\n');
})()
