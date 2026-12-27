// File dialogs and MCP requests can both be in flight while the musician keeps editing.
// Selection changes are harmless. Comparing the contents also catches direct edits during a drag.
export function watchProject(store) {
  const { session } = store;
  const contents = () => JSON.stringify({ ...store.project, selected: undefined });
  const before = contents();
  return () => session === store.session && before === contents();
}

const saving = new WeakSet();

/** Write one immutable snapshot. Only the same, unchanged session can be marked clean. */
export async function saveSnapshot(app, write, name = app.store.project.name) {
  const { store } = app;
  if (saving.has(store)) throw new Error('A save is already in progress. Wait for it to finish, then save again.');
  saving.add(store);
  try {
    const { session, project: { name: originalName } } = store;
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
