// Exercise the entire desktop export action. Trap the final picker so no real file is touched.
(async () => {
  const { store, actions } = window.openstudio;
  const api = window.studioAPI;
  const log = [];
  const check = (label, ok) => log.push((ok ? 'ok ' : 'FAIL ') + label);
  const writes = [];
  const { writeFile, pickFolder, writeInFolder } = api;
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
    api.pickFolder = async () => '/unused';
    const stems = [];
    api.writeInFolder = async ({ name, data, batch }) => {
      stems.push({ name, batch, bytes: data.byteLength });
      return name;
    };
    store.project.name = '🎹'.repeat(80);
    const files = await actions.exportStems();
    check('desktop stages master and four inserts in a single export', stems.length === 5 &&
      stems.every((entry) => Number.isInteger(entry.batch) && entry.batch === stems[0].batch && entry.bytes === 44 + 4 * 5 * 44100));
    check('stem filenames stay unique even with a long Unicode project name', files && new Set(files).size === 5);
  } finally { Object.assign(api, { writeFile, pickFolder, writeInFolder }); }
  return log.join('\n');
})()
