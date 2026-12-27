// Keep only weak sample identities in long-lived revision checks. Decoding a
// sample may populate its cache, but only replacing it changes the recording.
const samples = new WeakMap();
let serial = 0;
function sampleIdentity(sample) {
  if (!samples.has(sample)) samples.set(sample, ++serial);
  return samples.get(sample);
}

// Selection changes are harmless during file dialogs. Agent previews also use
// the selection to resolve references, so their guards include it.
export function watchProject(store, { selection = false } = {}) {
  const { session } = store;
  const contents = () => selection ? store.snapshot() : JSON.stringify({ ...store.project, selected: undefined });
  const before = contents();
  const bank = new Map();
  for (const [id, sample] of store.samples) bank.set(id, sampleIdentity(sample));
  return () => {
    if (session !== store.session || store.samples.size !== bank.size) return false;
    for (const [id, sample] of store.samples) if (!bank.has(id) || bank.get(id) !== samples.get(sample)) return false;
    return before === contents();
  };
}

const saving = new WeakSet();

/** Write one immutable snapshot. Only the same, unchanged session can be marked clean. */
export async function saveSnapshot(app, write, name = app.store.project.name) {
  const { store } = app;
  if (saving.has(store)) throw new Error('A save is already in progress. Wait for it to finish, then save again.');
  saving.add(store);
  try {
    const { session } = store;
    if (app.recorder?.capturing && !app.transport.playing) await app.recorder.whenFinished();
    if (session !== store.session) throw new Error('The project changed while finishing the recording.');
    const originalName = store.project.name;
    const unchanged = watchProject(store);
    const path = await write(store.serialize(name));
    if (!path || session !== store.session) return path;
    const clean = unchanged();
    store.filePath = path;
    if (store.project.name === originalName) store.project.name = path.split(/[\\/]/).pop().replace(/\.(osp|json)$/i, '') || name;
    store.dirty = !clean;
    if (clean) store.emit('project-saved');
    else app.autosave?.flush?.();
    app.toolbar?.refreshProject?.();
    globalThis.window?.studioAPI?.setTitle(`${store.dirty ? '*' : ''}${store.project.name} — OpenStudio`);
    return path;
  } finally {
    saving.delete(store);
  }
}

/** Shared by New, Open, Quit and the updater. A cancelled picker or failed save keeps the session open. */
export function createLeaveGuard(app, choose, notify) {
  const { store, transport } = app;
  let asking = false;
  let exiting = false;

  async function mayLeave(reason = 'switching projects') {
    if (asking) return false;
    if (saving.has(store)) {
      notify('Save in progress', 'Wait for the save to finish and try again.');
      return false;
    }
    asking = true;
    const { session } = store;
    try {
      const recording = () => transport.playing && transport.recording;
      if (!recording() && app.recorder?.capturing) await app.recorder.whenFinished();
      if (session !== store.session) return false;
      if (!store.dirty && !recording()) return true;
      const unchanged = watchProject(store);
      const answer = await choose(store.project.name, reason, recording());
      if (!answer || session !== store.session) return false;
      if (answer === 'discard' && !unchanged()) {
        notify('Project changed', 'New edits arrived while the dialog was open. Review them before discarding.');
        return false;
      }
      if (recording()) transport.stop();
      if (app.recorder?.capturing) await app.recorder.whenFinished();
      if (session !== store.session || recording()) return false;
      return answer === 'save' ? await app.actions.saveProject() : answer === 'discard';
    } finally {
      asking = false;
    }
  }

  async function exit(quit, reason = 'closing OpenStudio') {
    if (exiting) return;
    exiting = true;
    try {
      if (!await mayLeave(reason)) return;
      const { session } = store;
      const unchanged = watchProject(store);
      // Wait for the IndexedDB delete to commit. Suppress the pagehide flush only
      // after an explicit discard. Keep any edit that landed during the cleanup.
      const discarded = store.dirty;
      if (discarded) {
        store.dirty = false;
        await app.autosave?.discard();
      } else await app.autosave?.whenCleared?.();
      if (!unchanged() || store.dirty || app.recorder?.capturing || saving.has(store)) {
        if (discarded && store.session === session) store.dirty = true;
        app.autosave?.flush?.();
        return;
      }
      try { await quit(); }
      catch (err) {
        if (discarded && store.session === session) { store.dirty = true; app.autosave?.flush?.(); }
        notify('Could not close OpenStudio', err.message);
      }
    } finally {
      exiting = false;
    }
  }

  return { mayLeave, exit };
}
