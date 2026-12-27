// Exercise real WebKit IndexedDB, modal keyboard handling and project guards.
(async () => {
  const a = window.openstudio, { store, autosave } = a, log = [];
  const { backupRecord, listBackups, readBackup, writeBackup } = await import('./src/backupstore.js');
  const { Store } = await import('./src/state.js');
  const ok = (name, condition) => log.push((condition ? 'ok ' : 'FAIL ') + name);
  const q = (s) => document.querySelector(s);
  const until = async (test) => {
    const end = performance.now() + 5000;
    while (!test()) {
      if (performance.now() > end) throw new Error('Timed out waiting for ' + test);
      await new Promise((done) => setTimeout(done, 20));
    }
  };
  const key = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key, bubbles: true, cancelable: true,
  }));
  const bk = '.backup-dialog';
  const selected = () => q('.bk-row[aria-selected="true"]');
  const prompt = () => q('.modal:not(.backup-dialog)');
  let closed;
  const open = async () => { closed = a.actions.projectBackups(); await until(() => q(bk)); };
  store.resetToDefault();
  await autosave.discard();
  await open();
  ok('a fresh profile has no project copies and a keyboard-accessible keep action', !q('.bk-empty').hidden &&
    q('.bk-open').disabled && document.activeElement === q('.bk-keep'));
  const select = q('.bk-settings select');
  select.value = '10';
  select.dispatchEvent(new Event('change'));
  ok('history is optional and separate from crash recovery', autosave.minutes === 10 && q('.bk-status').textContent.includes('30 seconds'));
  q('.bk-keep').click();
  const input = prompt().querySelector('input');
  input.value = 'Before routing';
  key('Enter');
  await until(() => selected());
  ok('keeping a labelled version leaves the project clean', selected().textContent.includes('Before routing') &&
    !store.dirty && !store.undoStack.length && document.activeElement === q('.bk-list'));
  key('Escape');
  await closed;

  const source = new Store();
  source.project.name = 'Unfinished';
  source.filePath = '/Music/Unfinished.osp';
  const sample = source.addSample('raw.wav', new Uint8Array([34, 43, 55]).buffer);
  const crash = await writeBackup('crash', backupRecord(source, Date.now() + 6000), 'recovery');
  const offer = autosave.offerRecovery();
  await until(() => q('.backup-dialog.recovery'));
  ok('startup offers the interrupted project without unrelated copies', document.querySelectorAll('.bk-row').length === 1 &&
    selected().textContent.includes('Unfinished') && q('.bk-path').textContent === source.filePath);
  key('Escape');
  await offer;
  await autosave.offerRecovery();
  ok('Escape defers recovery once and keeps the stored samples', !q(bk) &&
    (await readBackup(crash)).samples[0].data.byteLength === 3 && store.project.name !== 'Unfinished');

  store.checkpoint();
  store.project.bpm = 83;
  await autosave.save();
  await open();
  ok('the dialog hides the live autosave and shows the last completed write', document.querySelectorAll('.bk-row').length === 2 &&
    q('.bk-status').textContent.includes('updated') && selected().textContent.includes('Unfinished'));
  key('End');
  ok('keyboard navigation updates the selected option', selected().textContent.includes('Before routing') &&
    q('.bk-list').getAttribute('aria-activedescendant') === selected().id);
  key('Home');
  key('Enter');
  await until(() => q('.modal-unsaved'));
  key('Escape');
  await closed;
  ok('cancelled recovery preserves current unsaved work and history', store.project.bpm === 83 && store.dirty && store.undoStack.length === 1);
  await open();
  q('.bk-open').click();
  await until(() => q('.modal-unsaved'));
  q('.modal-unsaved .btn').click();
  await closed;
  await until(() => store.project.name === 'Unfinished' && autosave.lastSaved);
  ok('recovery opens an unsaved copy with audio, independent of the original path', store.dirty && !store.filePath &&
    !store.undoStack.length && new Uint8Array(store.samples.get(sample).data).join() === '34,43,55');
  ok('opening a copy retains the original backup and starts a new recovery record', (await listBackups()).length === 3 &&
    (await readBackup(crash)).filePath === source.filePath);

  await open();
  q('.bk-delete').click();
  await until(() => prompt());
  key('Escape');
  ok('escaping delete returns focus to the undamaged list', q(bk) && selected().textContent.includes('Unfinished') && !prompt());
  q('.bk-delete').click();
  prompt().querySelector('.btn.primary').click();
  await until(() => document.querySelectorAll('.bk-row').length === 1);
  ok('explicit deletion removes only the selected copy', selected().textContent.includes('Before routing') &&
    (await listBackups()).length === 2 && store.project.name === 'Unfinished');
  key('Escape');
  await closed;
  await autosave.discard();
  return log.join('\n');
})()
