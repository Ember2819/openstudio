// Close the test process without the normal Discard / Save flow, then
// start the real app again against its isolated WebKit storage.
(async () => {
  const { store, autosave } = window.openstudio;
  const bytes = Uint8Array.from({ length: 4096 }, (_, i) => i & 255);
  store.addSample('keep.wav', bytes.buffer);
  store.checkpoint();
  store.project.name = 'Autosaved';
  store.filePath = '/Music/Autosaved.osp';
  await autosave.save();
  const saved = autosave.lastSaved && !autosave.error && !(await autosave.list()).length;
  return (saved ? 'ok ' : 'FAIL ') + 'a completed recovery write stays private to its live session';
})();
// @relaunch
(async () => {
  const { store, autosave } = window.openstudio;
  const until = async (test) => {
    const end = performance.now() + 10000;
    while (!test()) {
      if (performance.now() > end) throw new Error('Timed out waiting for ' + test);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const open = () => document.querySelector('.backup-dialog.recovery .bk-open');
  await until(open);
  open().click();
  await until(() => store.project.name === 'Autosaved' && autosave.lastSaved);
  const [sample] = store.samples.values();
  const recovered = store.dirty && !store.filePath && !store.undoStack.length && store.samples.size === 1 &&
    sample.name === 'keep.wav' && sample.data.byteLength === 4096 && new Uint8Array(sample.data).every((n, i) => n === (i & 255));
  await autosave.discard();
  return (recovered ? 'ok ' : 'FAIL ') + 'autosave recovery restores the project and every sample byte after relaunch';
})()
