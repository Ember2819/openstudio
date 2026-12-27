// Build a tiny FLP with one audio channel and two arrangements in memory.
// Exercise the packaged ZIP module in WebKit, including a dropped Blob.
(async () => {
  const a = window.openstudio, store = a.store, log = [];
  const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = await import('./vendor/zip.js/index-native.min.js');
  const { encodeWav } = await import('./src/audio/wav.js');
  const { flpReport } = await import('./src/ui/flpimport.js');
  const ok = (name, match) => log.push((match ? 'ok ' : 'FAIL ') + name);
  const q = (sel) => document.querySelector(sel);
  const until = async (sel) => {
    const end = performance.now() + 8000;
    while (!q(sel)) {
      if (performance.now() > end) throw new Error(sel + ' missing, dialog said ' + q('.modal-body')?.textContent);
      await new Promise((done) => setTimeout(done, 20));
    }
    return q(sel);
  };
  const word = (n) => [n & 255, n >>> 8 & 255];
  const dword = (n) => [...word(n), ...word(n >>> 16)];
  const ascii = (s) => Array.from(new TextEncoder().encode(s));
  const text = (s) => [2 * s.length, ...ascii(s).flatMap((c) => [c, 0])];
  const arr = (i, name, track) => [
    99, i, 0, 241, ...text(name), 148, ...dword(96), 205, ...text('Cue'),
    233, 60, ...dword(96), ...word(20480), ...word(0), ...dword(192), ...word(499 - track), ...new Array(46).fill(0),
  ];
  const events = [199, 4, ...ascii('21.0'), 64, 0, 0, 21, 4, 196, ...text('D:\\Kits\\Punch.wav'),
    ...arr(0, 'Draft', 3), ...arr(1, 'Final', 499)];
  const flp = new Uint8Array([...ascii('FLhd'), ...dword(6), ...word(0), ...word(1), ...word(96), ...ascii('FLdt'), ...dword(events.length), ...events]);
  const sample = new AudioBuffer({ numberOfChannels: 1, sampleRate: 44100, length: 2205 });
  sample.getChannelData(0)[10] = 0.5;
  const bytes = new Uint8Array(encodeWav(sample));
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 6 });
  for (const [name, data] of [['Mix.flp', flp], ['Alt/Edit.flp', flp], ['Kits/Punch.wav', bytes]]) {
    await zip.add(name, new Uint8ArrayReader(data));
  }
  const file = new File([await zip.close()], 'Session.ZIP');
  const escape = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const choose = (name, value) => {
    const select = q('select[name=' + name + ']');
    select.value = String(value);
    select.closest('.modal').querySelector('.btn.primary').click();
  };
  const before = store.snapshot();
  const cancelled = a.actions.dropFiles([file]);
  const picker = await until('select[name=entry]');
  ok('a dropped package lists both contained FLPs', picker.options.length === 2 && document.activeElement === picker);
  escape();
  await cancelled;
  ok('cancelling a project choice leaves the editor and sample bank intact', store.snapshot() === before &&
    !store.samples.size && !q('.modal') && !store.dirty);

  const openLoose = async () => {
    const result = a.actions.importFlpData(flp, 'Dropped.flp', { dropped: true });
    await until('select[name=arrangement]');
    choose('arrangement', 0);
    await until('.fl-link');
    return { result };
  };
  const drop = (target, files) => {
    const e = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { files } });
    target.dispatchEvent(e);
  };
  const dismissed = await openLoose();
  const filter = q('.fl-filter');
  ok('a loose FLP prompts before replacing the song', filter === document.activeElement &&
    q('.fl-apply').textContent === 'Use substitutes' && q('.fl-original b').textContent === 'Punch.wav');
  filter.value = 'noise';
  filter.dispatchEvent(new Event('input'));
  ok('filtering hides unrelated references', !q('.fl-link') && q('.fl-more'));
  filter.value = 'KITS';
  filter.dispatchEvent(new Event('input'));
  drop(q('.fl-links'), [new File([bytes], 'punch.WAV'), new File([bytes], 'unused.wav')]);
  ok('a batch drop matches the original filename', q('.fl-link.linked') && q('.fl-apply').textContent === 'Import');
  q('.fl-link .win-btn').click();
  ok('unlink restores the prompt and row focus', !q('.fl-link.linked') && document.activeElement === q('.fl-locate'));
  escape();
  ok('cancelling the sample picker leaves the song unchanged', await dismissed.result === null && store.snapshot() === before && !store.samples.size);

  const originalLibrary = a.browser.library;
  let reads = 0;
  a.browser.library = {
    folders: ['/Library'],
    scan: async () => ({ files: [{ path: '/Library/A/punch.wav' }, { path: '/Library/B/Punch.wav' }], errors: [] }),
    audioFile: () => { reads++; return { name: 'Punch.wav', data: bytes.buffer }; },
  };
  const pending = await openLoose();
  q('.fl-find').click();
  await until('.fl-find:enabled');
  ok('ambiguous folder matches stay unresolved without reading audio', !q('.fl-link.linked') &&
    q('.fl-destination').textContent === 'Several matches' && !reads);
  a.browser.library.scan = async () => ({ files: [{ path: '/Library/Kits/Punch.wav' }], errors: [] });
  q('.fl-find').click();
  await until('.fl-link.linked');
  ok('folder search waits for confirmation to load the matched file', !reads && !store.samples.size);
  store.project.name = 'Still editing';
  q('.fl-apply').click();
  ok('an edit made during relinking survives import', await pending.result === null && store.project.name === 'Still editing' &&
    reads === 1 && !store.samples.size && q('.modal-body').textContent.includes('changed'));
  q('.modal .btn.primary').click();
  a.browser.library = originalLibrary;
  const manual = await openLoose();
  drop(q('.fl-link'), [new File([new Uint8Array([1, 2])], 'bad.wav')]);
  q('.fl-apply').click();
  await until('.fl-message.error');
  ok('an unreadable choice remains editable without affecting the live project', q('.fl-message').textContent.includes('bad.wav') &&
    q('.fl-link.linked') && !store.samples.size);
  drop(q('.fl-original b'), [new File([bytes], 'Replacement.wav')]);
  q('.fl-apply').click();
  const linkedReport = await manual.result;
  const linked = [...store.samples.values()][0];
  ok('a valid renamed replacement keeps its decoded buffer and original Playlist placement', linked?.name === 'Replacement.wav' &&
    linked.buffer.duration > 0 && !linkedReport.missingSamples.length && store.project.playlist.clips[0]?.track === 3);
  const retained = await openLoose();
  q('.fl-apply').click();
  const substituted = await retained.result;
  ok('unresolved samples can still use substitutes', !store.samples.size && substituted.missingSamples.length === 1 &&
    store.project.playlist.clips[0]?.type === 'pattern');
  store.resetToDefault();

  const loading = a.actions.dropFiles([file]);
  await until('select[name=entry]');
  choose('entry', 'Alt/Edit.flp');
  const arrangement = await until('select[name=arrangement]');
  ok('the arrangement picker describes each Playlist', arrangement.options.length === 2 && arrangement.options[1].textContent.includes('Final'));
  choose('arrangement', 1);
  await loading;
  const [clip] = store.project.playlist.clips;
  ok('import restores the chosen arrangement with its cue and audio route', store.project.name === 'Edit' &&
    clip?.type === 'audio' && clip.track === 499 && clip.start === 4 && store.project.markers[0]?.name === 'Cue');
  ok('the original ZIP cannot become a save target', !store.filePath && store.dirty && !store.undoStack.length);
  const decoded = await a.engine.ensureSample(clip.sampleId);
  ok('the imported WAV decodes in WebKit with its exact encoded size', store.samples.size === 1 &&
    store.samples.get(clip.sampleId).data.byteLength === bytes.length && Math.abs(decoded.duration - 0.05) < 0.002);
  const report = flpReport({ flp: { title: 'Edit', version: '21', bpm: 120 }, entry: 'Alt/Edit.flp', missing: [] },
    { arrangementName: 'Final', channels: 1, patterns: 0, clips: 1, markers: 1, substituted: ['Plugin → Synth'], skipped: [] }, false);
  q('.flp-report summary').click();
  ok('the report discloses substitutions and keeps the chosen source visible', q('.flp-report details').open &&
    q('.fl-source').textContent.includes('Final') && q('.flp-report li').textContent === 'Plugin → Synth');
  q('.flp-report .btn.primary').click();
  await report;
  return log.join('\n');
})()
