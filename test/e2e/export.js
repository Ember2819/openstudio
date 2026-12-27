// Exercise the entire desktop export action. Trap the final picker so no real file is touched.
(async () => {
  const { store, actions } = window.openstudio;
  const api = window.studioAPI;
  const log = [];
  const check = (label, ok) => log.push((ok ? 'ok ' : 'FAIL ') + label);
  const writes = [];
  const write = api.writeFile;
  api.writeFile = async (meta) => { writes.push(meta); return meta.suggestedName; };
  try {
    store.resetToDefault();
    store.project.bpm = 120;
    store.currentPattern.bars = 4;
    for (const format of ['wav', 'mp3', 'flac']) {
      let clicked = false;
      const watch = new MutationObserver(() => {
        const dlg = document.querySelector('.modal-shade:last-child .modal');
        if (!clicked && dlg?.textContent.includes('Encoding ')) {
          clicked = true;
          dlg.querySelector('.btn').click();
        }
      });
      watch.observe(document.getElementById('overlay-root'), { childList: true, subtree: true, characterData: true });
      await actions.exportAudio(format);
      watch.disconnect();
      check(format + ' cancellation during encoding prevents a save dialog', clicked && writes.length === 0);
      check(format + ' closes the progress dialog', !document.querySelector('.modal-shade'));
    }
    store.currentPattern.bars = 1;
    await actions.exportAudio('wav');
    const file = writes.at(-1);
    check('a fresh WAV export succeeds after cancellation', writes.length === 1 && file?.suggestedName === 'Untitled.wav' && file.data.byteLength === 44 + 4 * 5 * 44100);
  } finally { api.writeFile = write; }
  return log.join('\n');
})()
