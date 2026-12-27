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
  return log.join('\n');
})()
