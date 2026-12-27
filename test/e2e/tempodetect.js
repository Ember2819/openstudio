(async () => {
  const a = window.openstudio, s = a.store;
  const { audioClipEditor, detectClipTempo } = await import('./src/ui/audioclip.js');
  const { sourceRange } = await import('./src/audio/cliprange.js');
  const q = (sel) => document.querySelector(sel);
  const waitFor = async (fn) => {
    const until = performance.now() + 10000;
    while (!fn()) {
      if (performance.now() > until) throw new Error('Timed out waiting for tempo controls.');
      await new Promise((done) => setTimeout(done, 15));
    }
  };
  const check = [];
  const ok = (name, result) => check.push((result ? 'ok ' : 'FAIL ') + name);
  const key = (el, key, timeStamp) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    if (timeStamp != null) Object.defineProperty(e, 'timeStamp', { value: timeStamp });
    el.dispatchEvent(e);
  };
  function input(selector, value) {
    const el = q(selector);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const box = q('.tempo-box');
  key(box, 'ArrowUp');
  s.addPattern('Unrelated edit');
  key(box, 'ArrowUp');
  s.undo();
  ok('a nearby edit splits the tempo undo group', s.project.bpm === 131 && s.currentPattern.name === 'Unrelated edit');
  s.resetToDefault();
  const tapping = a.actions.tapTempo();
  for (const ms of [50, 550, 1050, 2050, 2550]) key(q('.pulse-tap'), ' ', ms);
  ok('Space taps ignore a skipped beat and keep the current tempo until confirmation',
    q('.pulse-bpm').value === '120' && s.project.bpm === 130 && !s.undoStack.length);
  q('.pulse-apply').click();
  await tapping;
  ok('tap result updates the transport and toolbar in one step', s.project.bpm === 120 && q('.tempo-val').textContent === '120' && s.undoStack.length === 1);

  const rate = 44100;
  const buffer = new AudioBuffer({ sampleRate: rate, length: rate * 10, numberOfChannels: 2 });
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  for (let i = 0; i < left.length; i++) {
    const phase = (i / rate) % (60 / 137.5);
    left[i] = Math.sin(i / rate * 1750) * Math.exp(-phase * 35) * 0.3;
    right[i] = -left[i];
  }
  const id = s.addSample('Timing reference', new ArrayBuffer(4), buffer);
  const clip = s.addClip({ type: 'audio', start: 0, offset: 3, len: 64, sampleId: id, track: 1, fadeIn: 1, fadeOut: 2 });
  s.emit('playlist');
  const before = s.snapshot();
  const timing = () => sourceRange(clip, a.transport.songTempo);
  const original = timing();
  const editing = audioClipEditor(a, clip);
  await waitFor(() => q('.ac-fit-tempo'));
  q('.ac-fit-tempo').click();
  await waitFor(() => q('.pulse-choices button'));
  ok('source detector reads the trimmed stereo audio', Math.abs(+q('.pulse-bpm').value - 137.5) < 0.1);
  q('.pulse-play').click();
  ok('listen leaves the transport stopped', !a.transport.playing && q('.pulse-play').getAttribute('aria-pressed') === 'true');
  input('.pulse-bars', '3');
  q('.pulse-apply').click();
  await waitFor(() => q('.ac-body [name=mode]')?.value === 'stretch');
  ok('a three-bar clip is staged with the correct source tempo', q('.ac-body [name=len]').value === '48' &&
    q('.ac-body [name=bpm]').value === '90' && before === s.snapshot());
  q('.ac-actions .primary').click();
  await editing;
  const final = timing();
  ok('fit keeps both trimmed edges and both fades', Object.keys(original).every((k) => Math.abs(original[k] - final[k]) < 1e-6));
  s.undo();
  ok('undo restores the natural clip', before === s.snapshot());
  const project = detectClipTempo(a, s.project.playlist.clips[0]);
  await waitFor(() => q('.pulse-choices button'));
  const target = q('.pulse-target');
  target.value = 'project';
  target.dispatchEvent(new Event('change'));
  input('.pulse-bpm', '128');
  q('.pulse-apply').click();
  await project;
  ok('a project tempo change leaves the clip settings alone', s.project.bpm === 128 &&
    JSON.stringify(s.project.playlist.clips) === JSON.stringify(JSON.parse(before).playlist.clips));
  return check.join('\n');
})();
