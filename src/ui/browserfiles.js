import { fileName, SampleLibrary } from '../samplelibrary.js';
import { messageDialog } from './dialog.js';
import { showMenu } from './menu.js';

/** Both ordinary expansion and recursive search share the same directory
 * reads. Only search traverses closed folders, without changing expansion. */
export function browserFiles(app, render, preview, reset) {
  const api = window.studioAPI?.library;
  const library = api && new SampleLibrary(api, app.engine);
  const readFile = (path) => library.data.read(path);
  const audioFile = (path) => library.audioFile(path);
  const change = (method, path) => library.change(method, path)
    .catch((err) => messageDialog('Sample folder', err.message));
  const add = { label: 'Add a folder…', icon: 'plus', onClick: () => change('add') };
  let scan, partial, error;
  const expanded = new Map();

  function cancel() {
    scan?.abort();
    scan = partial = error = null;
  }
  library?.on('refresh', () => { cancel(); expanded.clear(); reset(); render(); });
  library?.on('error', () => render());

  function start() {
    const controller = scan = new AbortController();
    library.scan({
      signal: controller.signal,
      progress(files) {
        if (scan !== controller) return;
        partial = files;
        render();
      },
    }).catch((err) => {
      if (scan === controller && err.name !== 'AbortError') error = err;
    }).finally(() => {
      if (scan !== controller) return;
      scan = partial = null;
      render();
    });
  }

  function fileNode(path, detail) {
    return {
      label: fileName(path), title: path, detail, icon: 'wave', dragFile: path, favorite: 'file:' + path,
      hint: 'Click to preview · Double-click to add a sampler · Drag to the Playlist or Channel Rack',
      onClick: () => preview(path), onDbl: () => app.actions.addSamplerFromFile([audioFile(path)]),
    };
  }

  function load(dir) {
    const items = library.dirs.get(dir);
    if (!items) {
      // A search or MCP call may already be listing this folder. Subscribe
      // independently so cancelling the search cannot strand an open row.
      if (!expanded.has(dir)) {
        const task = library.list(dir);
        expanded.set(dir, task);
        task.then(() => {
          if (expanded.get(dir) !== task) return;
          expanded.delete(dir);
          render();
        }, (err) => {
          if (expanded.get(dir) === task) expanded.delete(dir);
          if (err.name !== 'AbortError') messageDialog('Sample folder', err.message);
        });
      }
      return [{ label: 'Loading…', icon: 'wave' }];
    }
    if (items instanceof Error) return [{ label: 'Cannot read this folder', icon: 'wave', hint: items.message }];
    if (!items.length) return [{ label: 'No audio files', icon: 'wave' }];
    return items.map((x) => x.dir
      ? { label: x.name, icon: 'folder', lazy: x.path, hint: x.path }
      : fileNode(x.path));
  }

  function folders() {
    if (!library) return [];
    return [
      ...library.folders.map((dir) => ({
        label: fileName(dir), icon: 'folder', lazy: dir, hint: dir, title: dir,
        onContext: (e) => showMenu([
          { label: 'Refresh folders', action: refresh },
          { label: 'Remove from Browser', action: () => change('remove', dir) },
        ], e.clientX, e.clientY),
      })),
      add,
    ];
  }

  function refresh() {
    if (library.error) return change('folders');
    library.refresh();
  }

  function search(filter) {
    if (!library || filter.empty || !library.folders.length) { cancel(); return []; }
    if (!library.index && !scan && !error && !library.error) start();
    const hits = [];
    for (const item of library.index?.files ?? partial ?? []) {
      if (filter.match(item.parent + ' / ' + item.name)) hits.push(fileNode(item.path, item.parent));
    }
    return hits;
  }
  function favorite(path) {
    if (!library?.folders.some((dir) => path.startsWith(dir.replace(/[\\/]$/, '') + '/') ||
      path.startsWith(dir.replace(/[\\/]$/, '') + '\\'))) return;
    return fileNode(path);
  }
  function status() {
    if (error || library?.error) return 'Folder access failed';
    if (scan) return 'Searching files…';
    const count = library?.index?.errors.length;
    if (count) return count + (count === 1 ? ' folder unavailable' : ' folders unavailable');
    return '';
  }

  return { library, readFile, audioFile, refresh, load, folders, search, cancel, favorite, status };
}
