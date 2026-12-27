(async () => {
  const a = window.openstudio, s = a.store, input = a.input;
  const q = (sel) => document.querySelector(sel);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const change = (sel, value) => {
    const el = q(sel);
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const checks = [];
  const ok = (name, pass) => checks.push((pass ? 'ok ' : 'FAIL ') + name);
  const log = input.scoreLog;
  let time = 0;
  log.clock = () => time;
  const first = s.selectedChannel;
  const keys = s.addChannel({ name: 'Test keys', type: 'synth' });
  s.project.bpm = 120;
  a.transport.setMode('song');
  function play(ch, p, start, duration) {
    s.selectChannel(ch.id);
    time = start;
    input.noteOn('u', p, 0.62);
    time += duration;
    input.noteOff('u');
  }
  play(first, 60, 1000, 100);
  play(first, 60, 6000, 100);
  play(keys, 70, 6460, 1500);
  a.engine.killAll();
  const before = s.snapshot();
  const dialog = a.actions.scoreLog();
  ok('last phrase omits the earlier isolated hit', q('.score-status').textContent.startsWith('2 notes'));
  change('.score-range', '2');
  ok('the two-minute window includes everything', q('.score-status').textContent.startsWith('3 notes'));
  change('.score-channel', String(first.id));
  ok('filter instruments before recovering', q('.score-status').textContent.startsWith('2 notes'));
  change('.score-channel', 'all');
  change('.score-range', 'phrase-1');
  change('.score-grid', '1');
  q('.score-listen').click();
  await wait(140);
  ok('preview starts without adding another copy to the log', q('.score-listen').getAttribute('aria-pressed') === 'true' &&
    s.snapshot() === before && log.snapshot().notes.length === 3);
  q('.score-commit').click();
  await dialog;
  ok('a fresh pattern keeps instruments separate and snaps only the starts',
    s.currentPattern.notes[first.id]?.[0].s === 0 && s.currentPattern.notes[keys.id]?.[0].s === 4 && s.currentPattern.notes[keys.id][0].l === 12);
  ok('recovery opens the piano roll, selects notes and starts Pattern mode at zero',
    a.editors.piano.win.visible && a.editors.piano.selection.has(s.currentPattern.notes[keys.id][0]) &&
    a.transport.mode === 'pattern' && a.transport.startStep === 0);
  s.undo();
  ok('one undo restores the previous song, retaining the in-memory score', s.snapshot() === before && log.snapshot().notes.length === 3);
  const next = a.actions.scoreLog();
  change('.score-destination', 'append');
  q('.score-commit').click();
  await next;
  ok('append places the passage after the original pattern in song mode', s.currentPattern.notes[first.id]?.[0].s === 16 && a.transport.mode === 'song');
  const nested = a.actions.scoreLog();
  q('.score-clear').click();
  document.querySelectorAll('.modal .btn.primary')[1].click();
  await nested;
  ok('clearing the log leaves the recovered pattern intact', !log.snapshot().notes.length && s.currentPattern.notes[keys.id]?.length === 1);
  await a.actions.toggleScoreLog();
  play(first, 61, 9500, 150);
  ok('the Tools switch can disable collection', !log.enabled && !log.snapshot().notes.length);
  return checks.join('\n');
})();
