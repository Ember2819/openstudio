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
  return results.join('\n');
})()
