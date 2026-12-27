// Drop a real WAV in the rack and playlist, undo, redo and round-trip the audio bank.
(async () => {
  const { store, actions, transport } = window.openstudio;
  const { encodeWav } = await import('./src/audio/wav.js');
  const results = [];
  const check = (name, cond) => results.push(`${cond ? 'ok' : 'FAIL'} ${name}`);
  const buffer = new AudioBuffer({ numberOfChannels: 1, sampleRate: 44100, length: 33333 });
  buffer.getChannelData(0)[500] = 0.5;
  const file = new File([encodeWav(buffer)], 'Transient.wav', { type: 'audio/wav' });
  await actions.dropFiles([file]);
  const channel = store.selectedChannel;
  const decoded = store.samples.get(channel.sampleId)?.buffer;
  check('WAV drop adds an audible sampler channel', channel.type === 'sampler' && Math.abs(decoded?.duration - buffer.duration) < 0.001);
  check('undo removes the imported file as well as the channel', store.undo() && !store.samples.size);
  check('redo restores the decoded buffer', store.redo() && store.samples.get(channel.sampleId).buffer === decoded);
  const [clip] = await actions.importSamples([{ id: channel.sampleId }], { track: 124, start: 3.5 });
  check('placing a library sample reuses its data', store.samples.size === 1 && clip?.sampleId === channel.sampleId);
  check('native duration survives a fractional drop', Math.abs(clip?.len * transport.stepDur - buffer.duration) < 0.001);
  const text = store.serialize();
  store.load(text);
  const restored = await window.openstudio.engine.ensureSample(channel.sampleId);
  check('reopening restores the sampler and playlist reference', store.selectedChannel.sampleId === channel.sampleId
    && store.project.playlist.clips[0]?.sampleId === channel.sampleId && Math.abs(restored.duration - buffer.duration) < 0.001);
  const sources = [];
  for (const rate of [8000, 22050, 44100, 48000, 96000]) {
    const buf = new AudioBuffer({ numberOfChannels: 2, sampleRate: rate, length: 1001 });
    buf.getChannelData(0)[123] = -0.875;
    buf.getChannelData(1)[1000] = 0.375;
    const file = new File([encodeWav(buf, { bits: 24 })], 'Impulse.wav', { type: 'audio/wav' });
    const [id] = await actions.importSamples([file]);
    sources.push([id, rate]);
  }
  const intact = (buffer, rate) => buffer?.length === 1001 && buffer.sampleRate === rate &&
    buffer.getChannelData(0)[123] === -0.875 && buffer.getChannelData(1)[1000] === 0.375;
  check('WAV import preserves original frame numbers at five rates',
    sources.every(([id, rate]) => intact(store.samples.get(id).buffer, rate)));
  store.load(store.serialize());
  const { Engine } = await import('./src/audio/engine.js');
  const copy = store.renderCopy();
  const analysis = new Engine(copy, new OfflineAudioContext(2, 1024, 22050));
  for (const [id, rate] of sources) {
    const measured = await analysis.ensureSample(id);
    const live = await window.openstudio.engine.ensureSample(id);
    check('a low-rate analysis cannot change the reopened ' + rate + ' Hz sample', intact(measured, rate) && intact(live, rate));
  }
  analysis.dispose();
  return results.join('\n');
})()
