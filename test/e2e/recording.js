// Audio recording through the webview's mock input device (a test tone). Runs inside the app.
(async () => {
  const a = window.openstudio;
  const s = a.store;
  const t = a.transport;
  const log = [];
  const ok = (name, cond) => log.push(`${cond ? 'ok' : 'FAIL'} ${name}`);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 4000) => { for (let i = 0; i < ms / 50 && !fn(); i++) await wait(50); return fn(); };

  s.resetToDefault();
  t.setMode('pattern');
  t.setRecordNotes(false);
  t.setRecordAudio(true);
  t.setRecording(true);
  t.setCountIn(2);
  t.play();
  ok('playing before permission arrives waits for the device', t.state === 'opening');
  ok('arming opens the input device', await until(() => a.recorder.armed));
  ok('audio recording switches to song mode', await until(() => t.mode === 'song'));
  ok('the input has signal', await until(() => a.recorder.level > 0.01, 3000));

  ok('the count-in starts once audio is ready', t.playing && t.countdown > 0 && !a.recorder.active.chunks.length);
  t.stop();
  await a.recorder.whenFinished();
  ok('stop during a count-in leaves no empty clip or delayed click', !s.project.playlist.clips.length && a.engine.clicks.size === 0);
  t.setCountIn(0);
  t.seek(16);
  t.play();
  await wait(1600);
  t.stop();
  const clip = await until(() => s.project.playlist.clips.find((c) => c.type === 'audio'), 3000) && s.project.playlist.clips.find((c) => c.type === 'audio');
  ok('stopping leaves an audio clip in the playlist', !!clip);
  if (clip) {
    const sample = s.samples.get(clip.sampleId);
    const secs = sample.buffer.duration;
    ok('the take starts where playback started', Math.abs(clip.start - 16) < 1e-6);
    ok('the take is about as long as the playback', secs > 1.3 && secs < 2.0);
    ok('the clip length matches the take', Math.abs(clip.len - secs / t.stepDur) < 0.05);
    let peak = 0;
    const d = sample.buffer.getChannelData(0);
    for (let i = 0; i < d.length; i += 3) peak = Math.max(peak, Math.abs(d[i]));
    ok('the take has the input signal', peak > 0.01);
    ok('it is stored as a float WAV', new DataView(sample.data).getUint16(20, true) === 3);
    ok('the track is named Audio', s.project.playlist.tracks[clip.track].name === 'Audio');
    s.undo();
    ok('undo removes the take', !s.project.playlist.clips.some((c) => c.type === 'audio'));
  }

  // loop recording: every pass of the loop is its own take, stacked, the earlier ones muted
  s.project.loop = { start: 16, end: 24 }; // half a bar: 1 s at 120 BPM
  s.project.bpm = 120;
  s.emit('project');
  t.setLoop(true);
  t.seek(16);
  t.play();
  await wait(2600);
  t.stop();
  const takes = (await until(() => s.project.playlist.clips.filter((c) => c.type === 'audio').length >= 3, 4000), s.project.playlist.clips.filter((c) => c.type === 'audio'));
  ok('loop recording makes one take per pass', takes.length === 3);
  ok('every pass starts at the loop start', takes.every((c) => Math.abs(c.start - 16) < 1e-6));
  ok('passes go on their own tracks', new Set(takes.map((c) => c.track)).size === takes.length);
  ok('only the last pass plays', takes.slice(0, -1).every((c) => c.mute) && !takes.at(-1).mute);
  ok('a full pass is one loop long', Math.abs(s.samples.get(takes[1]?.sampleId)?.buffer.duration - 1) < 0.02);
  s.undo();
  ok('undo removes all the passes at once', !s.project.playlist.clips.some((c) => c.type === 'audio'));
  t.setLoop(false);

  t.setRecording(false);
  ok('turning recording off closes the device', await until(() => !a.recorder.armed, 2000));

  // playing again right after a stop, while the first take is still being finished
  const audioClips = () => s.project.playlist.clips.filter((c) => c.type === 'audio').length;
  t.setRecording(true);
  await until(() => a.recorder.armed);
  t.seek(0);
  t.play();
  await wait(700);
  t.stop();
  t.play();
  await wait(900);
  // …and switching recording off in the middle of a take
  t.setRecording(false);
  ok('stop and play in quick succession gives two takes', await until(() => audioClips() === 2, 3000));
  const restarts = s.project.playlist.clips.filter((c) => c.type === 'audio');
  ok('both takes begin at step zero with no delay for draining the first', restarts.length === 2 && restarts.every((c) => Math.abs(c.start) < 0.05));
  ok('switching recording off during a take closes the device', await until(() => !a.recorder.armed, 2000));
  t.stop();

  // A seek is not an overdub. A new take can start past the old song end.
  t.setRecording(true);
  await until(() => a.recorder.armed);
  t.seek(32.125);
  t.play();
  await wait(340);
  t.seek(40.3125);
  await wait(420);
  t.stop();
  await a.recorder.whenFinished();
  const sought = s.project.playlist.clips.filter((c) => c.type === 'audio').slice(2);
  ok('separate audio passages after a seek are both audible', sought.length === 2 &&
    sought[0].start === 32.125 && sought[1].start === 40.3125 && sought.every((c) => !c.mute && c.len > 0));
  s.undo();
  ok('one undo removes the seek passages and keeps previous recordings', audioClips() === 2);
  // The WebKit recorder should save precisely the selected frames
  // even with a timer callback after the punch-out.
  s.project.loop = { start: 5.25, end: 9.75 };
  s.emit('loop');
  t.setPunch(true);
  t.seek(3);
  t.play();
  ok('punch waits through the lead-in without buffering it', a.recorder.active?.from === Infinity && !t.punching);
  ok('punch stops automatically at the out point', await until(() => !t.playing));
  await a.recorder.whenFinished();
  const punched = s.project.playlist.clips.filter((c) => c.type === 'audio').at(-1);
  const exactFrames = Math.round(t.stepDur * 4.5 * a.engine.ctx.sampleRate);
  ok('only the audio frames inside the fractional range are stored', punched?.start === 5.25 &&
    s.samples.get(punched.sampleId)?.buffer.length === exactFrames);
  t.setPunch(false);
  t.setRecording(false);

  // monitoring: the input plays through a mixer track (its meter moves) without recording
  await a.recorder.setMonitor(5);
  ok('monitoring opens the input', await until(() => a.recorder.armed));
  // the fake device only beeps briefly once a second: watch the meter closely for a few seconds
  let heard = false;
  for (let i = 0; i < 1000 && !heard; i++) { const [l, r] = a.engine.readLevels(5); heard = l > 0.01 || r > 0.01; await wait(4); }
  ok('the monitored input reaches its mixer track', heard);
  const { moveInserts } = await import('./src/mixerorder.js');
  const monitorSource = a.recorder.monitorDest;
  moveInserts(s, [5], 4);
  ok('the monitored input follows a moved insert', a.recorder.monitorTrack === 9 && a.engine.track(9).source === monitorSource);
  s.undo();
  ok('undo keeps the monitored input on the original insert', a.recorder.monitorTrack === 5 && a.engine.track(5).source === monitorSource);
  a.recorder.setLayout('left');
  t.setRecording(true);
  t.seek(4);
  t.play();
  await wait(330);
  t.stop();
  await a.recorder.whenFinished();
  const returned = s.project.playlist.clips.filter((c) => c.type === 'audio').at(-1);
  ok('mono input records a one-channel WAV routed to its monitoring insert',
    s.project.playlist.tracks[returned.track].mixer === 5 &&
    s.samples.get(returned.sampleId).buffer.numberOfChannels === 1 &&
    new DataView(s.samples.get(returned.sampleId).data).getUint16(22, true) === 1);
  t.setRecording(false);
  a.recorder.setLayout('stereo');
  await a.recorder.setMonitor(null);
  ok('monitoring off closes the input', await until(() => !a.recorder.armed, 2000));

  t.setRecordAudio(false);
  t.setRecordNotes(true);
  s.resetToDefault();
  const key = (code, ctrlKey = false) => document.body.dispatchEvent(new KeyboardEvent('keydown', {
    code, ctrlKey, key: code.slice(-1).toLowerCase(), bubbles: true, cancelable: true,
  }));
  key('KeyP', true);
  ok('Ctrl+P restores the last count length', t.countIn === 2);
  key('KeyI', true);
  t.setRecording(true);
  t.play();
  a.toolbar.update();
  ok('Ctrl+I shows how to start even with a count-in selected', !t.playing && document.querySelector('.time-big').textContent === 'Play a note');
  key('KeyZ');
  await wait(110);
  document.body.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true }));
  const written = s.currentPattern.notes[s.selectedChannel.id];
  ok('the first typing note starts the song and lands on the downbeat', t.playing && written?.length === 1 && written[0].s === 0);
  t.stop();
  t.setRecording(false);
  t.setWaitForInput(false);
  t.setCountIn(0);
  return log.join('\n');
})()
