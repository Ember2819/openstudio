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
    store.project.name = 'Drums';
    store.project.mode = 'song';
    store.addClip({ start: 0, len: 64, pat: store.currentPattern.id, track: 0 });
    store.project.loop = { start: 16, end: 24 };
    const transport = window.openstudio.transport;
    transport.setLoop(true);
    const q = (sel) => document.querySelector('.ex-form ' + sel);
    const control = (name) => q('[name=' + name + ']');
    const set = (name, value) => {
      control(name).value = value;
      control(name).dispatchEvent(new Event('input', { bubbles: true }));
    };
    const key = (target, key, code, props) => target.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...props }));
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const before = store.snapshot();
    key(window, 'r', 'KeyR', { ctrlKey: true, altKey: true });
    await settle();
    check('export shortcut selects the active playlist loop and focuses Source', document.activeElement === control('source') &&
      control('source').value === 'loop' && control('start').value === '2:1' && control('end').value === '2:9');
    const overview = q('canvas');
    overview.setPointerCapture = () => {};
    const { left, width } = overview.getBoundingClientRect();
    for (const [type, fraction] of [['pointerdown', 0.5], ['pointermove', 0.75], ['pointerup', 0.75]]) {
      overview.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: left + width * fraction, bubbles: true }));
    }
    check('dragging the song thumbnail sets an exact range', control('start').value === '3:1' && control('end').value === '4:1');
    q('.ex-reset').click();
    key(control('end'), 'ArrowDown', 'ArrowDown');
    check('reset and arrow keys refine a selection', control('start').value === '2:1' && control('end').value === '2:8');
    set('start', '2:0');
    check('invalid locations explain the meter and prevent file writes', q('.primary').disabled && q('.ex-warning').textContent.includes('16 steps'));
    set('source', store.currentPattern.id);
    check('a pattern choice resets the range without switching transport mode', control('start').value === '1:1' &&
      control('end').value === '2:1' && store.project.mode === 'song');
    set('bits', 32); set('sampleRate', 96000); set('format', 'mp3');
    check('MP3 only offers valid rates and shows the bitrate field', control('sampleRate').value === '48000' &&
      control('bitrate').offsetWidth && !control('bits').offsetWidth && control('dither').disabled);
    set('format', 'flac');
    check('FLAC returns to the PCM rate and uses 24-bit samples', control('sampleRate').value === '96000' && control('bits').value === '24');
    set('format', 'wav');
    check('returning to WAV preserves the original resolution', control('bits').value === '32' && control('sampleRate').value === '96000');
    key(control('format'), 'Escape', 'Escape');
    await settle();
    check('escape leaves the live loop and files alone', !q('canvas') && writes.length === 1 && store.snapshot() === before);

    const custom = actions.exportOptions();
    await settle();
    set('sampleRate', 48000); set('tailMode', 'cut'); set('bits', 24);
    set('end', '2:5.5');
    check('the summary follows the fractional range and bit depth', q('.ex-summary').textContent.includes('0:00.56') &&
      q('.ex-summary').textContent.includes('163 kB') && control('tail').disabled);
    q('.primary').click();
    await custom;
    const audio = new DataView(writes.at(-1).data);
    check('the custom desktop WAV has exactly the displayed duration', writes.length === 2 && audio.byteLength === 44 + 27000 * 6 &&
      audio.getUint16(34, true) === 24 && audio.getUint32(24, true) === 48000 && store.snapshot() === before);

    const split = actions.exportOptions();
    await settle();
    set('format', 'flac'); set('tailMode', 'wrap'); set('tail', 0.1);
    set('output', 'stems');
    check('the stem preview counts the master and inserts', q('.ex-summary').textContent.includes('5 files'));
    q('.primary').click();
    const paths = await split;
    check('desktop FLAC stems are staged with the right extension', paths?.length === 5 && paths.every((p) => p.endsWith('.flac')) &&
      stems.length === 10 && stems.slice(-5).every((f) => f.batch === stems.at(-1).batch && f.bytes > 42));

    const stale = actions.exportOptions();
    await settle();
    store.project.bpm++;
    q('.primary').click();
    await stale;
    check('a changed project invalidates the previous export window', writes.length === 2 &&
      document.querySelector('.modal-body')?.textContent.includes('project changed'));
    key(window, 'Escape', 'Escape');
  } finally { Object.assign(api, { writeFile, pickFolder, writeInFolder }); }
  return log.join('\n');
})()
