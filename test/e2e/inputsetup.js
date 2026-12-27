// The desktop test harness supplies WebKit's simulated microphone.
(async () => {
  const app = window.openstudio, { recorder: rec, transport, store } = app;
  const q = (s) => document.querySelector(s);
  const log = [];
  const ok = (name, cond) => log.push((cond ? 'ok ' : 'FAIL ') + name);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = async (fn) => {
    for (let i = 0; i < 120 && !fn(); i++) await wait(40);
    return fn();
  };

  q('.rec-options').click();
  [...document.querySelectorAll('.menu-item')].find((r) => r.textContent.includes('Set up audio input')).click();
  await wait(40);
  ok('opening audio settings does not open a device', !!q('.in-setup') && !rec.armed && !rec.opening);
  q('.in-check').click();
  ok('a level check reads both inputs without arming or monitoring', await until(() =>
    rec.armed && rec.level && q('.in-level output').textContent !== '−∞') &&
    !transport.recording && !rec.capturing && rec.monitorTrack == null);
  q('.in-reset').click();
  ok('the reset button clears peak latches', rec.peaks.every((v) => v === 0));
  const offset = q('.in-timing input');
  offset.value = '15.3';
  offset.dispatchEvent(new Event('change'));
  ok('manual timing adjustment is shown together with the device and graph delay', rec.correction === 15.3 &&
    /Automatic .*Total/.test(q('.in-timing').textContent));
  q('.in-zero').click();
  q('.in-done').click();
  ok('closing the setup panel ends a temporary level check', await until(() => !rec.armed && !rec.testing));

  const closed = app.actions.inputSetup();
  q('.in-route').click();
  const input = q('.mx-chooser input');
  input.value = '500';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(60);
  ok('the playback destination can be selected independently of monitoring', rec.recordTrack === 500 &&
    !rec.armed && q('.in-route').textContent.includes('500'));
  q('.in-layout [data-value="right"]').click();
  q('.in-monitor').click();
  ok('explicit monitoring opens the selected mono source', await until(() => rec.armed) &&
    rec.monitorTrack === 500 && rec.layout === 'right' && rec.monitorDest === app.engine.track(500).source);
  q('.in-arm').click();
  ok('arming audio enables the input source without losing notes', transport.recording && transport.recordAudio && transport.recordNotes);
  q('.in-arm').click();
  ok('disarming only audio leaves notes and monitoring on', !transport.recordAudio && transport.recording && rec.armed);
  q('.in-done').click();
  await closed;
  ok('monitoring stays active when closing setup', rec.armed && rec.monitorTrack === 500 && !rec.testing);
  store.resetToDefault();
  ok('a different project releases live input and clears the monitor route', await until(() => !rec.armed) &&
    rec.monitorTrack == null && rec.recordTrack === 0 && !transport.recording);

  const mixer = app.wm.get('mixer');
  mixer.show();
  store.project.selected.mixer = 3;
  store.emit('mixerSelection');
  await wait(120);
  q('.mx-set-input').click();
  ok('mixer input settings select the insert without opening the device', rec.recordTrack === 3 &&
    q('.in-route').textContent.includes('3') && !rec.armed);
  q('.in-check').click();
  q('.in-done').click();
  await wait(350);
  ok('closing immediately cancels a pending device open', !rec.testing && !rec.armed && !rec.opening);
  return log.join('\n');
})()
