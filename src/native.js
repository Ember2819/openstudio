// The bridge to the native side (src-tauri/): defines window.studioAPI, the only place that knows about Tauri. It is
// imported first by main.js. Without Tauri (unit tests, a plain browser) nothing is defined.
const tauri = globalThis.window?.__TAURI__?.core;

/** Run a native command. Commands reject with plain text; callers expect an Error. */
const call = (cmd, args, options) => tauri.invoke(cmd, args, options).catch((err) => { throw err instanceof Error ? err : new Error(String(err)); });

const toBytes = (data) => (typeof data === 'string' ? new TextEncoder().encode(data)
  : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));

/** Run a command that takes file contents: they travel as raw bytes, the other arguments in a header. */
const send = (cmd, data, meta) => call(cmd, toBytes(data), { headers: { 'x-meta': encodeURIComponent(JSON.stringify(meta)) } });

const listen = (fn) => Object.assign(new tauri.Channel(), { onmessage: fn });

/** OSP provides text. FL Studio projects and zipped packages use raw bytes. */
async function readProject(res) {
  if (!res) return null;
  const data = await call('file_read', { path: res.path });
  return res.kind === 'flp' ? { ...res, data } : { ...res, text: new TextDecoder().decode(data) };
}

/** One file after the other, so a project with hundreds of samples does not read them all at once. */
async function readSamples(list, optional = false) {
  const out = [];
  // A native grant is single-use. Several references in an FLP may lead to the same
  // local file, so retain the reference for each channel but read the bytes once.
  const resolved = new Map();
  for (const { ref, name, path } of list) {
    if (!resolved.has(path)) {
      try { resolved.set(path, await call('file_read', { path })); }
      catch (err) {
        if (!optional) throw err;
        resolved.set(path, null); // importFlp includes the reference in its missing-samples report
      }
    }
    const data = resolved.get(path);
    if (data) out.push({ ref, name, path, data });
  }
  return out;
}

// Native temporary files keep large renders off the JS heap. Only publish after
// every stem has been encoded, including when the user cancels between passes.
async function exportBatch(run) {
  const batch = await call('export_begin');
  let result;
  try {
    result = await run(batch);
  } catch (err) {
    await call('export_end', { batch, publish: false });
    throw err;
  }
  await call('export_end', { batch, publish: true });
  return result;
}

const fileOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => (a.dir === b.dir ? fileOrder.compare(a.name, b.name) || a.name.localeCompare(b.name) : a.dir ? -1 : 1);

if (tauri) {
  const jobs = new Map();
  window.studioAPI = {
    testRun: !!window.__OPENSTUDIO__?.testRun,
    saveProject: ({ text, ...meta }) => send('project_save', text, meta),
    openProject: () => call('project_open').then(readProject),
    recent: {
      list: () => call('recent_list'),
      open: (file) => call('recent_open', { file }).then(readProject),
      clear: () => call('recent_clear'),
    },
    openSamples: () => call('sample_open').then(readSamples),
    flpSamples: (paths) => call('flp_samples', { paths }).then((list) => readSamples(list, true)),
    writeFile: ({ data, ...meta }) => send('file_write', data, meta),
    pickFolder: (opts) => call('dir_pick', opts),
    exportBatch,
    writeInFolder: ({ data, ...meta }) => send('dir_write', data, meta),
    library: {
      folders: () => call('lib_folders'),
      add: () => call('lib_add'),
      remove: (path) => call('lib_remove', { path }),
      list: (dir) => call('lib_list', { dir }).then((list) => list.sort(byName)),
      read: (file) => call('lib_read', { file }),
    },
    /** A file of the app itself, from assets/. */
    readAsset: async (rel) => {
      const res = await fetch(`assets/${rel}`);
      if (!res.ok) throw new Error(`assets/${rel} is missing (${res.status})`);
      return res.arrayBuffer();
    },
    updates: {
      info: () => call('update_info'),
      check: () => call('update_check'),
      install: (onProgress) => call('update_install', { onProgress: listen(onProgress) }),
      cancel: () => call('update_cancel'),
      restart: () => call('update_restart'),
      openRelease: () => call('update_open_release'),
    },
    copyText: (text) => call('clipboard_write', { text }),
    setTitle: (title) => call('window_title', { title }),
    watchClose: (fn) => call('window_watch_close', { onRequest: listen(fn) }),
    requestClose: () => call('window_request_close'),
    exit: () => call('window_exit'),
    /** MIDI input: resolves to the devices; `onEvent` gets { type: 'message', id, data } and { type: 'devices', devices }. */
    openMidi: (onEvent) => call('midi_open', { onEvent: listen(onEvent) }),
    // MCP (src/agent): the native side hosts the server, the page owns the project and runs the tools
    agent: {
      info: () => call('agent_info'),
      setAccess: (access, previous) => {
        // Native cancels one request per message. Finishing the active job
        // can run the next queued edit between those messages, so abort the
        // whole queue in this turn, before any of its promises can resume.
        const update = call('agent_set_access', { access });
        if (access !== previous) for (const job of jobs.values()) job.abort();
        return update;
      },
      register: (tools, handler, activity) => {
        const onCall = listen(async ({ type, id, name, args, status, access }) => {
          if (type === 'activity') { activity({ id, name, status }); return; }
          if (type === 'cancel') { jobs.get(id)?.abort(); jobs.delete(id); return; }
          if (type !== 'run') return;
          const controller = new AbortController();
          jobs.set(id, controller);
          let result;
          try { result = await handler(name, args, controller.signal, access); }
          catch (err) { result = { ok: false, error: err?.message || 'The request failed.' }; }
          // A client that disconnected needs no reply. For a local abort
          // still answer in case the native mode change itself failed.
          if (!jobs.delete(id)) return;
          if (controller.signal.aborted) result = { ok: false, error: 'Request cancelled because MCP access changed.' };
          await call('agent_result', { id, result });
        });
        return call('agent_register', { tools, onCall });
      },
      readFile: (path) => call('agent_read_file', { path }),
      exportBatch,
      writeFile: (path, data, batch) => send('agent_write_file', data, { path, batch }),
    },
  };

  // A system webview is a browser: it has a context menu (Back, Reload …) and keys that reload the page, which would
  // lose the session. Text fields keep their menu (cut, copy, paste).
  const isField = (t) => t?.closest?.('input, textarea, [contenteditable]');
  window.addEventListener('contextmenu', (e) => { if (!isField(e.target)) e.preventDefault(); });
  const BROWSER_KEYS = new Set(['F3', 'F5', 'F7', 'Ctrl+KeyR', 'Ctrl+KeyF', 'Ctrl+KeyG', 'Ctrl+KeyP', 'Ctrl+KeyU', 'Ctrl+KeyJ', 'Alt+ArrowLeft', 'Alt+ArrowRight', 'BrowserBack', 'BrowserForward', 'BrowserRefresh']);
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey ? 'Ctrl+' : e.altKey ? 'Alt+' : '';
    if (BROWSER_KEYS.has(mod + e.code) || /^F\d+$/.test(e.key) && BROWSER_KEYS.has(e.key)) e.preventDefault();
  }, true);
}
