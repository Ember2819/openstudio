// Exercise tempo changes, exact crop boundaries, channel isolation and automation in WebKit.
(async () => {
  const { Store } = await import('./src/state.js');
  const { renderSteps } = await import('./src/audio/render.js');
  const { valueToNorm } = await import('./src/automation.js');
  const SR = 44100;
  const log = [];
  const check = (label, ok, detail = '') => log.push((ok ? 'ok ' : 'FAIL ') + label + (ok ? '' : ' ' + detail));
  function volume(data, start, end) {
    let peak = 0;
    for (let i = Math.floor(start * SR); i < Math.floor(end * SR); i++) peak = Math.max(peak, Math.abs(data[i]));
    return peak;
  }
  function hz(data, start, end) {
    let cycles = 0;
    for (let i = Math.floor(start * SR); i < Math.floor(end * SR); i++) if (data[i] < 0 && data[i + 1] >= 0) cycles++;
    return cycles / (end - start);
  }
  const render = async (s, end, opts = {}) => (await renderSteps(s, end, {
    sampleRate: SR, tail: 0, configure: (e) => e.bypassLimiter(), ...opts,
  })).getChannelData(0);

  const s = new Store();
  s.project.mode = 'song';
  s.project.bpm = 120;
  const tone = new AudioBuffer({ length: SR * 2, sampleRate: SR });
  for (let i = 0; i < tone.length; i++) tone.getChannelData(0)[i] = Math.sin(2 * Math.PI * 220 * i / SR) / 4;
  const id = s.addSample('220 Hz', new ArrayBuffer(1), tone);
  const clip = s.addClip({ type: 'audio', sampleId: id, track: 0, start: 0, len: 6 });
  const target = { kind: 'tempo' };
  const auto = s.addAutomation({ name: 'Half tempo', target, value: valueToNorm(s, target, 60), len: 4 });
  s.addClip({ type: 'auto', autoId: auto.id, track: 2, start: 2, len: 4 });
  for (const mode of ['natural', 'stretch', 'resample']) {
    if (mode !== 'natural') clip.stretch = { mode, bpm: 120 };
    const data = await render(s, 6);
    check(mode + ' keeps playing through the tempo change', volume(data, 1.1, 1.2) > 0.14);
    const f = hz(data, 0.55, 1.15);
    check(mode + ' pitch after the change', Math.abs(f - (mode === 'resample' ? 110 : 220)) < 4, f + ' Hz');
    const seek = await render(s, 6, { from: 3.5 });
    check(mode + ' seek uses the same pitch', Math.abs(hz(seek, 0.05, 0.55) - f) < 4);
  }
  const solo = await render(s.renderCopy({ solo: 1 }), 6);
  check('a channel stem excludes unconnected playlist audio', volume(solo, 0, 1) === 0);
  s.addNote(s.currentPattern, 1, { s: 0, l: 1, p: 60, v: 1 });
  clip.mute = true;
  const muted = await render(s, 6);
  check('a muted song renders silence even when there are notes in the rack', volume(muted, 0, 1) === 0);
  return log.join('\n');
})()
