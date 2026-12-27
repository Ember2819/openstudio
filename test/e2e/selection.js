// Read and change highlights through MCP, then work on the same selection
// through WebKit keyboard navigation and the ordinary project undo stack.
(async () => {
  const app = window.openstudio, { store, wm } = app, log = [];
  const { runTool } = await import('./src/agent/index.js');
  const ok = (name, condition) => log.push((condition ? 'ok ' : 'FAIL ') + name);
  const settle = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const call = async (name, args) => {
    const r = await runTool(app, name, args);
    if (!r.ok) throw new Error(r.error);
    await settle();
    return r.value;
  };
  const read = () => call('get_selection');
  const set = (args) => call('set_selection', args);
  const grid = (id) => wm.get(id).body.querySelector('.pr-scroller');
  const active = (id) => document.getElementById(grid(id).getAttribute('aria-activedescendant'));
  const key = (id, key) => grid(id).dispatchEvent(new KeyboardEvent('keydown', {
    key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true,
  }));

  store.resetToDefault();
  const [kick, clap] = store.project.channels;
  const pat = store.currentPattern;
  const note = (v) => ({ p: 96, s: 192, l: 2, v });
  const part = pat.notes[clap.id] = [{ p: 48, s: 0, l: 1, v: 0.8 }, note(0.2), note(0.6)];
  store.normalizePattern(pat);
  store.emit('notes');
  const clips = [0, 250, 499].map((track) => store.addClip({ pat: pat.id, start: track, track, len: 8, group: 42 }));
  store.emit('playlist');
  wm.get('mixer').hide();
  const picked = await set({
    rackChannels: [kick.id, clap.id], channel: clap.id, mixerTracks: [499, 500], mixerTrack: 500, focus: 'piano',
    noteIndices: [2], clipIds: [clips[2].id],
  });
  ok('rack and hidden mixer share their live highlights with the client', picked.mixerTrack === 500 &&
    picked.mixerTracks.join() === '499,500' && document.querySelectorAll('.cr-row.chosen').length === 2);
  ok('focus fits a distant selected note without selecting its unison twin', picked.activeWindow === 'piano' &&
    picked.notes[0].index === 2 && grid('piano').scrollLeft > 0 && wm.get('piano').el.querySelector('.pr-status').textContent.includes('1 note selected'));
  grid('piano').focus({ preventScroll: true });
  await settle();
  ok('the roll cursor starts on the correct voice', active('piano')?.getAttribute('aria-posinset') === '3' &&
    active('piano')?.getAttribute('aria-selected') === 'true');
  key('piano', 'ArrowLeft');
  key('piano', ' ');
  const add = await read();
  ok('keyboard highlights are immediately visible to clients', add.notes.map((n) => n.index).join() === '1,2' &&
    add.revision === picked.revision && add.selectionRevision !== picked.selectionRevision);
  const stale = await runTool(app, 'remove_notes', { channel: clap.id, filter: { selection: picked.selectionRevision } });
  ok('an outdated request preserves both voices and history', !stale.ok && part.length === 3 && store.undoStack.length === 0);

  const focus = await set({ focus: 'playlist', expectedSelection: add.selectionRevision });
  grid('playlist').focus({ preventScroll: true });
  await settle();
  ok('focus reveals the last Playlist lane without expanding the group', focus.clipCount === 1 && grid('playlist').scrollTop > 0 &&
    active('playlist')?.id === 'pl-clip-' + clips[2].id && active('playlist')?.getAttribute('aria-selected') === 'true');
  await set({ focus: 'mixer' });
  ok('a far mixer group comes into view with the correct primary strip', document.querySelector('.mx-scroll').scrollLeft > 0 &&
    document.querySelectorAll('.mx-strip.selected').length === 2 &&
    document.activeElement === document.querySelector('.mx-strip[data-track="500"] .mx-name'));
  const rack = await set({ focus: 'rack' });
  ok('revealing editors alone keeps the same selection revision', rack.activeWindow === 'rack' &&
    rack.selectionRevision === add.selectionRevision && store.undoStack.length === 0);

  await call('edit_clips', { action: 'mute', selection: rack.selectionRevision });
  ok('a group member can be muted alone', clips.map((c) => c.mute).join() === 'false,false,true');
  const one = await set({ focus: 'piano', noteIndices: [1] });
  await call('remove_notes', { channel: clap.id, filter: { selection: one.selectionRevision } });
  const after = await read();
  ok('deleted notes leave the selection and their twins stay put', after.noteCount === 0 &&
    pat.notes[clap.id].length === 2 && pat.notes[clap.id][1] === part[2] && store.undoStack.length === 2);
  store.undo();
  await settle();
  ok('one undo restores the removed voice and keeps the preceding clip edit', store.currentPattern.notes[clap.id].length === 3 &&
    store.project.playlist.clips.at(-1).mute);
  await set({ rackChannels: [kick.id], mixerTracks: [0], clipIds: [], noteIndices: [] });
  const reset = await read();
  ok('clear highlights and return to the master', reset.rackChannels.join() === String(kick.id) &&
    reset.mixerTracks.join() === '0' && !reset.noteCount && !reset.clipCount);
  return log.join('\n');
})()
