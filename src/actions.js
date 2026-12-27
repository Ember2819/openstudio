import { promptDialog, confirmDialog, customDialog, messageDialog, progressDialog, shortcutsDialog } from './ui/dialog.js';
import { createLeaveGuard, saveSnapshot, watchProject } from './projectio.js';
import { decodeImport, isAudioFile, sampleTitle } from './samples.js';
import { importPadFiles } from './padedit.js';
import { linkRecordings } from './takegroups.js';
import { clipBounds } from './clipedit.js';
import { renderableClips } from './playlistops.js';
import { MAX_STEP, playlistSolo } from './timeline.js';
import { TempoMap } from './tempo.js';
import { renderSteps } from './audio/render.js';
import { inputSetup } from './ui/inputsetup.js';
import { sampleEditor } from './ui/sampleeditor.js';
import { autoMixDialog } from './ui/automix.js';
import { exportDialog } from './ui/exportdialog.js';
import { exportStemFiles } from './audio/stem-export.js';
import { encodeWav, encodeWavAsync } from './audio/wav.js';
import { exportPlan, exportStore, renderExport, encodeExport } from './audio/export.js';
import { STEPS_PER_BAR, validTimeSig } from './state.js';
import { ENGINES, ENGINE_PRESETS, SYNTH_PRESETS } from './audio/instruments.js';
import { getSoundfont } from './audio/engine.js';
import { defaultEffectParams } from './audio/effects.js';
import { buildCatalog } from './audio/catalog.js';
import { buildMidi } from './midifile.js';
import { parseMidi, importMidiClip } from './midiimport.js';
import { parseFlp, importFlp, flpSamplePaths } from './flp.js';
import { assignSlices } from './audio/slicing.js';
import { tools as produceTools } from './agent/tools/produce.js';
import { STYLES } from './agent/music/styles.js';
import { automationName, describeTarget, targetValid, readTarget, valueToNorm } from './automation.js';
import { ACTIONS, resolveCombo } from './ui/tiling.js';
import { keymap, COMMANDS, comboLabel } from './keymap.js';

/** Help → Keyboard shortcuts inside the editors (the app-wide ones come from the keymap). Keys: alternatives separated by " / ", combos joined with "+". */
const SHORTCUTS = [
  ['Play from the computer keyboard', [
    ['Z S X D C V G B H N J M', 'Lower octave'],
    ['Q 2 W 3 E R 5 T 6 Y 7 U', 'Upper octave'],
  ]],
  ['Piano roll', [
    ['Double-click / Enter', 'Open a single note’s properties'],
    ['Insert', 'Add a note at a precise position'],
    ['Tab', 'Focus the notes to browse with arrow keys'],
    ['Space / Escape', 'Select a focused note / return to playback'],
    ['Del', 'Delete selected notes'],
    ['Ctrl+A / Ctrl+D', 'Select all / deselect'],
    ['Ctrl+C / Ctrl+X / Ctrl+V', 'Copy / cut / paste'],
    ['Ctrl+B', 'Duplicate the selection or the whole phrase'],
    ['Alt+Q', 'Preview quantization, strength and swing'],
    ['Ctrl+Q / Shift+Q', 'Quantize notes / start times only'],
    ['Ctrl+Shift+← / Ctrl+Shift+→', 'Rotate note starts within each bar'],
    ['Shift+D', 'Shorten long notes to the grid'],
    ['Ctrl+L', 'Quick legato'],
    ['Ctrl+G', 'Glue same-pitch notes'],
    ['Shift+↑ / Shift+↓', 'Transpose a semitone'],
    ['Ctrl+↑ / Ctrl+↓', 'Transpose an octave'],
    ['Alt+R', 'Randomize velocity'],
    ['Alt+A', 'Arpeggiate…'],
    ['Alt+S', 'Strum…'],
    ['Alt+U', 'Chop…'],
    ['Alt+K', 'Limit to range…'],
    ['Alt+V / Ctrl+Alt+V', 'Show ghost notes / allow editing'],
    ['Ctrl+Alt+Home', 'Enable resizing from the left edge'],
    ['Shift+Drag', 'Clone notes with Draw, replace pitches with Paint'],
    ['Ctrl+Drag', 'Temporary select tool'],
    ['Alt+Wheel', 'Change velocity over a note, key height elsewhere'],
    ['Ctrl+Shift+Wheel', 'Adjust key height'],
    ['Shift+Enter', 'Show or hide the event lane'],
    ['Right-drag', 'Draw a ramp in the event lane'],
    ['Shift+Drag', 'Adjust one voice in the event lane'],
  ]],
  ['Automation', [
    ['← / →', 'Visit points'],
    ['Shift+← / Shift+→', 'Move selected points in time'],
    ['↑ / ↓', 'Raise or lower levels (Shift for fine control)'],
    ['Ctrl+← / Ctrl+→', 'Extend the point selection'],
    ['Enter / Insert', 'Type a value / insert on the curve'],
    ['Ctrl+C / Ctrl+V', 'Copy / paste a point value'],
    ['Ctrl+Drag', 'Select a rectangle or lock a point’s time'],
    ['Shift+Drag', 'Lock level or draw held steps'],
    ['Alt+Drag', 'Bypass snap'],
    ['Shift+Right-click', 'Add a point without changing the curve'],
    ['Right-click', 'Open point menu or reset a diamond handle'],
    ['Ctrl+Wheel / Ctrl+0', 'Zoom / fit the entire curve'],
  ]],
  ['Playlist', [
    ['Ctrl+B', 'Duplicate selected clips'],
    ['Ctrl+G / Ctrl+Shift+G', 'Group / ungroup selected clips'],
    ['Ctrl+D', 'Deselect clips'],
    ['Shift+Drag / Right-drag', 'Set the loop region (on the ruler)'],
    ['Ctrl+Drag / Alt+Drag', 'Snap to the grid / bypass snap on the ruler'],
    ['Ctrl+Shift+L', 'Enter a range in bars and steps'],
    ['Ctrl+← / Ctrl+→', 'Move the range left / right by its length'],
    ['Ctrl+Insert / Ctrl+Delete', 'Insert space / close a gap on all tracks'],
    ['Ctrl+Shift+B', 'Duplicate the time range on all tracks'],
    ['Right-click', 'Open range and marker commands on the ruler'],
    ['Alt+T', 'Add a marker at the playhead'],
    ['Click / Drag / Double-click', 'Jump to / move / rename a marker'],
    ['Double-click', 'Clear the loop region (on the ruler)'],
    ['Right-click', 'Clip menu (on a clip title)'],
    ['Right-click', 'Add a point on automation or open the point menu'],
    ['Shift+Right-click', 'Split on the automation curve'],
    ['Paint', 'Draw steps on automation (Shift for holds)'],
    ['Tab', 'Focus the clip list to browse without a mouse'],
    ['← / → / ↑ / ↓', 'Visit clips by time or by track in the clip list'],
    ['Space / Shift+Space', 'Select or clear a group / individual clip'],
    ['Shift+Arrows', 'Nudge selected clips by one grid line or track'],
    ['Alt+Shift+Wheel', 'Nudge clips by 1/16 of a step'],
    ['Ctrl+↑ / Ctrl+↓', 'Select the neighboring track, add Alt to extend'],
    ['Shift+F10', 'Open the current clip menu'],
    ['Enter / Double-click', 'Open the clip source or audition audio'],
    ['F2 / Insert', 'Edit clip placement / place a pattern'],
    ['Escape', 'Leave clip navigation and return Space to playback'],
    ['Shift+F', 'Show or hide audio clip fades and gain'],
    ['Alt+Click', 'Reset a fade, curve or gain handle'],
    ['Ctrl+Drag', 'Bend one side of a crossfade'],
    ['Right-click', 'Set a fade or gain value on its handle'],
  ]],
  ['Channel rack', [
    ['Ctrl+Click / Shift+Click', 'Toggle a channel or select a range'],
    ['Drag / Right-drag', 'Select rows or toggle them on the selector strips'],
    ['Shift+↑ / Shift+↓', 'Extend the row selection'],
    ['Ctrl+A / Escape', 'Select all or keep the active channel'],
    ['Alt+↑ / Alt+↓', 'Move the selected channels'],
    ['Shift+Wheel', 'Move a channel from its name button'],
    ['Ctrl+C / Ctrl+X / Ctrl+V', 'Copy, cut or replace selected rows in a pattern'],
    ['Ctrl+L', 'Route each selected channel to a free mixer insert'],
  ]],
  ['Drum pads', [
    ['↑ / ↓ / ← / →', 'Move between pads'],
    ['PageUp / PageDown', 'Switch pad bank'],
    ['Space / Enter', 'Play the focused pad'],
    ['F2 / Del', 'Rename or clear the pad'],
    ['Ctrl+C / Ctrl+V', 'Copy or paste a sound, keeping the destination key'],
    ['Shift+Drop', 'Add sounds as layers on one pad'],
    ['Escape', 'Cancel MIDI learn or return Space to playback'],
  ]],
  ['Browser', [
    ['↑ / ↓ / ← / →', 'Move through results or open and close folders'],
    ['Home / End', 'Jump to the first or last row'],
    ['Page Up / Page Down', 'Move one page'],
    ['F3 / Shift+F3', 'Next or previous result'],
    ['Space', 'Preview a sound or stop a sample'],
    ['Alt+Click', 'Play a sample to the end'],
    ['Shift+Click', 'Keep the sample playing while opening folders'],
    ['Enter', 'Open or add the selected item'],
    ['*', 'Star or unstar the selected sound or effect'],
  ]],
  ['Mixer', [
    ['Ctrl+G', 'Find a track by number, name, input or effect'],
    ['← / →', 'Select the previous or next insert from a track header'],
    ['Shift+Click', 'Select a range of inserts'],
    ['Ctrl+Click', 'Add or remove one insert from the selection'],
    ['Ctrl+A / Escape', 'Select all visible inserts or just the current one'],
    ['Alt+← / Alt+→', 'Move the selection with its routing'],
    ['Shift+Wheel', 'Move a track from its header'],
    ['Ctrl+L', 'Route selected channels here'],
    ['Ctrl+Shift+L', 'Route one channel per insert starting here'],
    ['Alt+L', 'Select the rack channels routed here'],
    ['F2', 'Rename a track and color the selection'],
    ['Enter', 'Type a fader level in dB'],
    ['Alt+Drag', 'Move one linked fader independently'],
    ['Shift+Click Send', 'Use only that destination'],
    ['Right-click Send', 'Choose routing or add a sidechain'],
  ]],
  ['Mixer effect slots', [
    ['Alt+↑ / Alt+↓', 'Swap with the previous or next slot'],
    ['Drag', 'Swap two slots or add a browser effect to an empty slot'],
  ]],
  ['Timeline navigation', [
    ['PageUp / PageDown', 'Zoom in / out'],
    ['Shift+1 / Shift+2 / Shift+3', 'Wide / medium / close view'],
    ['Shift+4', 'Return to previous zoom'],
    ['Shift+5 / Shift+Z', 'Fit the selection or the whole arrangement'],
  ]],
  ['Mouse', [
    ['Ctrl+Wheel', 'Zoom piano roll / playlist'],
    ['Shift+Wheel', 'Scroll sideways'],
    ['Right-click', 'Delete notes / clips, erase steps'],
    ['Right-click', 'Automate a knob or fader, or link it to a MIDI controller'],
    ['Double-click', 'Reset a fader'],
  ]],
];

const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();

export function createActions(app) {
  const { store, transport } = app;

  /** Run a file operation; a failure (disk full, no permission, file gone) is shown instead of getting lost. */
  const tryFile = async (title, fn) => {
    try { return await fn(); } catch (err) { messageDialog(title, err.message); return undefined; }
  };

  const { mayLeave, exit } = createLeaveGuard(app, (name, reason, recording) => customDialog(
    'Unsaved changes',
    [`Save changes to “${name}” before ${reason}?`, recording ? 'Saving will stop recording and include the current take.' : null],
    [
      { label: 'Discard', value: 'discard' },
      { label: 'Cancel', value: null },
      { label: 'Save', value: 'save', primary: true },
    ], 'modal-unsaved'), messageDialog);

  function canOpen(unchanged) {
    if (unchanged()) return true;
    messageDialog('Open project', 'The current project changed while opening the file. Your latest changes are still here. Try opening the file again.');
    return false;
  }

  async function exportProgress(title, run, external) {
    app.toolbar?.setBusy?.(title + '…');
    const dlg = progressDialog(title, 'Preparing…');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    dlg.done.then(cancel);
    if (external?.aborted) cancel();
    else external?.addEventListener('abort', cancel, { once: true });
    const progress = (label, start = 0, share = 1) => (fraction) => {
      dlg.set(start + fraction * share, `${label}… ${Math.round(fraction * 100)}%`);
    };
    try {
      return await run(controller.signal, progress);
    } catch (err) {
      if (err.name !== 'AbortError') messageDialog('Export failed', err.message);
      return null;
    } finally {
      external?.removeEventListener('abort', cancel);
      dlg.close();
      app.toolbar?.setBusy?.(null);
    }
  }

  let exportDefaults = {};
  async function exportSnapshot(opts) {
    const { session } = store;
    transport.stop();
    if (app.recorder?.capturing) await app.recorder.whenFinished();
    if (store.session !== session) return null;
    return tryFile('Cannot export', () => {
      const plan = exportPlan(store, opts);
      return { plan, snapshot: exportStore(store, plan) };
    });
  }

  const a = {
    inputSetup: () => inputSetup(app),
    exit,
    undo() { store.undo(); },
    redo() { store.redo(); },

    async newProject() {
      if (!(await mayLeave())) return;
      transport.stop();
      store.resetToDefault();
      store.filePath = null;
      app.autosave?.discard();
    },

    /**
     * Start a new project from a style template: the instruments, mixer routing, buses, master chain, tempo and swing
     * the producer tools use for that style (agents' setup_song), with empty patterns.
     */
    async newFromTemplate(style) {
      if (!(await mayLeave())) return false;
      if (!a.catalog()) { messageDialog('New from template', 'The instrument bank is still loading — try again in a moment.'); return false; }
      transport.stop();
      store.resetToDefault();
      store.filePath = null;
      const setup = produceTools.find((t) => t.name === 'setup_song');
      try {
        setup.run({ style, clear: true, name: STYLES[style].name }, app);
      } catch (err) {
        messageDialog('New from template', err.message);
        return false;
      }
      // a fresh start: nothing to undo, nothing unsaved
      store.undoStack = [];
      store.redoStack = [];
      store.dirty = false;
      store.emit('project');
      app.autosave?.discard();
      return true;
    },

    projectBackups: () => app.autosave.browse(),
    async openBackup(rec) {
      if (!await mayLeave('opening a backup')) return false;
      transport.stop();
      // Opening an older version must never make Ctrl+S overwrite its source.
      if (rec.project) store.load(rec.project, null, { samples: rec.samples ?? [] });
      else store.load(rec.text, null);
      store.dirty = true;
      store.emit('project');
      app.autosave?.discard();
      app.autosave?.flush();
      return true;
    },

    async openProject(recentPath = null) {
      if (!(await mayLeave())) return;
      const unchanged = watchProject(store);
      const res = await tryFile('Could not open project', () => (recentPath ? window.studioAPI.recent.open(recentPath) : window.studioAPI.openProject()));
      if (!res) { if (res === null && recentPath) messageDialog('Could not open project', `${recentPath} is no longer there.`); return; }
      if (!canOpen(unchanged)) return;
      if (res.kind === 'flp') await a.importFlpData(res.data, res.path);
      else a.loadProjectText(res.text, res.path);
    },

    /** Open a project dropped on the window. The page only gets its contents, not where it is: Save asks for a place. */
    async openDroppedProject(file) {
      if (!(await mayLeave())) return;
      const unchanged = watchProject(store);
      const flp = /\.flp$/i.test(file.name);
      const data = await tryFile('Could not open project', () => flp ? file.arrayBuffer() : file.text());
      if (data === undefined || !canOpen(unchanged)) return;
      if (flp) await a.importFlpData(data, file.name, { dropped: true });
      else a.loadProjectText(data, null, file.name);
    },

    loadProjectText(text, path, fileName = path) {
      try {
        transport.stop();
        store.load(text, path);
      } catch (err) {
        messageDialog('Could not open project', err.message);
        return;
      }
      // a project is called what its file is called (the file was written before it got its name)
      store.project.name = baseName(fileName).replace(/\.(osp|json)$/i, '') || store.project.name;
      store.emit('project');
      app.autosave?.discard();
    },

    /** Open an FL Studio project: its patterns, playlist, channels and mixer, with stand-ins for FL-only plugins. */
    async importFlpData(data, path = '', { dropped = false } = {}) {
      let flp;
      try {
        flp = parseFlp(data);
      } catch (err) {
        messageDialog('Could not open FL Studio project', err.message);
        return null;
      }
      const unchanged = watchProject(store);
      const refs = flpSamplePaths(flp);
      // where a dropped project came from is unknown, so its samples can't be looked up
      const found = refs.length && !dropped ? await tryFile('Could not read the samples', () => window.studioAPI.flpSamples(refs)) ?? [] : [];
      if (!canOpen(unchanged)) return null;
      const samples = new Map(found.map((f) => [f.ref, { name: f.name, data: f.data }]));
      transport.stop();
      const fileName = baseName(path).replace(/\.flp$/i, '');
      let report;
      try { report = importFlp(store, flp, { name: fileName, samples }); }
      catch (err) { messageDialog('Could not open FL Studio project', err.message); return null; }
      store.filePath = null; // saving writes an .osp beside it, never over the .flp
      store.finishLoad();
      store.dirty = true;
      app.autosave?.discard();
      const notes = [];
      notes.push(`FL Studio ${flp.version || '(unknown version)'} project: ${report.channels} channels, ${report.patterns} patterns, ${report.clips} playlist clips, ${flp.bpm} BPM.`);
      if (report.substituted.length) notes.push(`\nStand-ins for FL Studio plugins and missing samples:\n• ${report.substituted.slice(0, 14).join('\n• ')}${report.substituted.length > 14 ? `\n… and ${report.substituted.length - 14} more` : ''}`);
      if (report.skipped.length) notes.push(`\nEffects with no equivalent (left out): ${report.skipped.slice(0, 10).join(', ')}${report.skipped.length > 10 ? '…' : ''}`);
      if (report.missingSamples.length) notes.push(`\n${report.missingSamples.length} ${dropped ? 'sample file(s) are missing: samples are only found when the project is opened with File → Open.' : `sample file(s) were not found next to the project. Use FL Studio's "Export project data files" (or zip the project with its samples) to bring them along.`}`);
      notes.push('\nPlugin settings, automation clips and mixer effect settings are not imported. Save to keep it as an OpenStudio project.');
      if (!window.studioAPI.testRun) messageDialog('Imported FL Studio project', notes.join('\n'));
      return report;
    },

    async saveProject(forceDialog = false) {
      const { session } = store;
      const path = await tryFile('The project was not saved', () => saveSnapshot(app, (text) => window.studioAPI.saveProject({
        suggestedName: `${store.project.name}.osp`, text, forceDialog, knownPath: store.filePath,
      })));
      return !!path && store.session === session && !store.dirty;
    },

    /** Add a generator channel: 'drum' (preset = { name, voice }) or any engine in ENGINES (preset = { name, params }). */
    addChannel(type, preset) {
      if (type === 'drum') return store.addChannel({ name: preset.name, type: 'drum', voice: preset.voice });
      if (!ENGINES[type]) throw new Error(`Unknown channel type ${type}`);
      const p = preset || (type === 'synth' ? SYNTH_PRESETS.Leads[0] : null);
      return store.addChannel({ name: preset ? preset.name : ENGINES[type].label, type, preset: p ? p.params : null });
    },

    /** Add a SoundFont channel: { name, bank, program, fixedKey?, rootPitch? } */
    addInstrument(spec) {
      return store.addChannel({ type: 'sf', ...spec });
    },

    catalog() {
      const sf = getSoundfont();
      if (!sf) return null;
      if (!a._catalog) a._catalog = buildCatalog(sf);
      return a._catalog;
    },

    async addPads(kind = 'starter', files) {
      const ready = kind === 'files' ? await a.prepareSamples(files) : [];
      if (kind === 'files' && !ready.length) return null;
      const ch = await tryFile('Load drum kit', () => store.transaction(() => {
        const ch = store.addChannel({ name: 'Drum pads', type: 'pads', emptyPads: kind !== 'starter', mixer: store.freeMixerTrack() ?? 0 });
        if (ready.length) importPadFiles(store, ch, 0, ready, 'map');
        return ch;
      }));
      if (ch && store.channel(ch.id) === ch) a.openChannelSettings?.(ch.id);
      return ch;
    },

    async loadPads(ch, index, mode = 'map', files) {
      const before = ch.pads;
      const ready = await a.prepareSamples(files);
      if (!ready.length) return [];
      return await tryFile('Load drum pads', () => {
        if (ch !== store.channel(ch.id) || ch.pads !== before) throw new Error('The kit changed during loading. Check the pads and try again.');
        return importPadFiles(store, ch, index, ready, mode);
      }) ?? [];
    },

    /** Menu used by the toolbar (ADD) and the channel rack "+" button. */
    channelMenuItems() {
      const cat = a.catalog();
      const items = [
        ...Object.entries(ENGINES).map(([type, info]) => ({
          label: info.label,
          submenu: [
            { label: `Empty ${info.label.toLowerCase()}`, action: () => a.addChannel(type) },
            { separator: true },
            ...Object.entries(ENGINE_PRESETS[type]).map(([cat, list]) => ({ label: cat, submenu: list.map((pr) => ({ label: pr.name, action: () => a.addChannel(type, pr) })) })),
          ],
        })),
        { label: 'Sampler…', action: () => a.addSamplerFromFile() },
        { label: 'Drum pads', submenu: [
          { label: 'Starter kit', action: () => a.addPads() },
          { label: 'Build kit from samples…', action: () => a.addPads('files') },
          { label: 'Empty pads', action: () => a.addPads('empty') },
        ] },
        { separator: true },
      ];
      if (!cat) return [...items, { label: 'Loading instruments…', disabled: true }];
      items.push({
        label: 'Instruments',
        submenu: cat.families.map((f) => ({
          label: f.name,
          submenu: f.presets.map((p) => ({ label: p.name, action: () => a.addInstrument({ name: p.name, bank: p.bank, program: p.program }) })),
        })),
      });
      items.push({
        label: 'Drum kits',
        submenu: cat.kits.map((k) => ({
          label: k.name,
          submenu: [
            { label: 'Full kit (all keys)', action: () => a.addInstrument({ name: k.name, bank: 128, program: k.program, rootPitch: 36 }) },
            { separator: true },
            ...k.pieces.filter((pc) => pc.key >= 27).map((pc) => ({ label: pc.name, action: () => a.addInstrument({ name: pc.name, bank: 128, program: k.program, fixedKey: pc.key }) })),
          ],
        })),
      });
      return items;
    },

    /** Decode outside the live project. A cancelled picker or failed batch imports nothing. */
    async prepareSamples(files) {
      const { project } = store;
      return await tryFile('Could not import the audio', async () => {
        const ready = [];
        for (const file of files ?? await window.studioAPI.openSamples() ?? []) {
          if (file.id != null) {
            const sample = store.samples.get(file.id);
            const buffer = await app.engine.ensureSample(file.id);
            if (!sample || !buffer) throw new Error('The selected sample is unavailable.');
            ready.push({ ...sample, id: file.id, buffer });
          } else ready.push(await decodeImport(app.engine, file));
          if (store.project !== project) return [];
        }
        return ready;
      }) ?? [];
    },

    editSample(id, target) {
      return tryFile('Sample editor', () => sampleEditor(app, id, target));
    },

    async editSampleFile(file) {
      const [source] = await a.prepareSamples([file]);
      if (source) return tryFile('Sample editor', () => sampleEditor(app, null, { kind: 'library' }, source));
    },

    async addSamplerFromFile(files, target = null) {
      const before = target?.type === 'sampler' ? JSON.stringify(target) : null;
      const ready = await a.prepareSamples(files);
      if (!ready.length || (target && store.channel(target.id) !== target)) return;
      if (before && JSON.stringify(target) !== before) {
        messageDialog('Load sample', 'Sampler changed during import. Check the channel and try again.');
        return;
      }
      store.transaction(() => {
        ready.forEach((file, i) => {
          const sampleId = file.id ?? store.addSample(file.name, file.data, file.buffer);
          const name = sampleTitle(file.name);
          if (!i && target?.type === 'sampler') {
            Object.assign(target, { name, sampleId });
            assignSlices(target, null);
            delete target.zones;
          } else {
            const ch = store._addChannel({ name, type: 'sampler', sampleId });
            store.project.selected.channel = ch.id;
          }
        });
        store.emit('channels');
        store.emit('selection');
      });
    },

    /** Add audio files to the project library, or drop them onto consecutive playlist tracks. */
    async importSamples(files, place = null) {
      const ready = await a.prepareSamples(files);
      if (!ready.length) return [];
      if (place && place.track + ready.length > store.project.playlist.tracks.length) {
        messageDialog('Not enough playlist tracks', 'Drop these files higher in the playlist so each one has a track.');
        return [];
      }
      return store.transaction(() => {
        const items = ready.map((file, i) => {
          const sampleId = file.id ?? store.addSample(file.name, file.data, file.buffer);
          if (!place) return sampleId;
          const start = Math.max(0, place.start);
          const len = transport.songTempo.stepsForDuration(start, file.buffer.duration);
          return store.addClip({ type: 'audio', sampleId, track: place.track + i, start, len });
        });
        if (place) store.emit('playlist');
        store.emit('sampleReady');
        return items;
      });
    },

    async renameChannel(id) {
      const ch = store.channel(id ?? store.project.selected.channel);
      if (!ch) return;
      const name = await promptDialog('Rename channel', ch.name);
      if (name && name.trim()) { store.checkpoint(); ch.name = name.trim(); store.emit('channels'); }
    },

    async renamePattern(id) {
      const pat = store.pattern(id ?? store.project.selected.pattern);
      const name = await promptDialog('Rename pattern', pat.name);
      if (name && name.trim()) { store.checkpoint(); pat.name = name.trim(); store.emit('patterns'); store.emit('selection'); }
    },

    clearPattern() {
      store.checkpoint();
      store.currentPattern.notes = {};
      store.emit('notes');
    },

    autoMix() { return autoMixDialog(app); },

    resetMixer() {
      store.resetMixer();
      app.engine.syncAll();
      store.emit('mixer');
      store.emit('mixerSelection');
    },

    toggleBrowser() {
      document.getElementById('browser').classList.toggle('collapsed');
      document.getElementById('browser-splitter').classList.toggle('collapsed');
      app.emit('browser');
    },

    showShortcuts() {
      // the app-wide commands as currently bound (Settings → Keys), then the editors' own keys
      const byGroup = new Map();
      for (const [id, label, group] of COMMANDS) {
        const keys = keymap.binds(id).map(comboLabel).filter((k, i, all) => all.indexOf(k) === i);
        if (keys.length) (byGroup.get(group) ?? byGroup.set(group, []).get(group)).push([keys.join(' / '), label]);
      }
      const groups = [...byGroup.entries(), ...SHORTCUTS];
      const t = app.tiler;
      if (t) {
        const rows = ACTIONS.filter(([id]) => t.cfg.binds[id]?.length)
          .map(([id, label]) => [t.cfg.binds[id].map((b) => resolveCombo(b, t.cfg.mod)).join(' / '), label]);
        groups.splice(byGroup.size, 0, [`Tiling windows${t.active ? '' : ' (off — first one turns it on)'}`, rows]);
      }
      shortcutsDialog('Keyboard shortcuts', groups);
    },

    async showAbout() {
      const info = await window.studioAPI.updates.info().catch(() => null);
      messageDialog('About OpenStudio', `OpenStudio ${info?.version ?? ''}\nAn open-source digital audio workstation inspired by the classic pattern-based workflow.\n\nBuilt with Tauri and the Web Audio API.`);
    },

    showAgents() { app.prefs?.open('agents'); },

    /**
     * Change the project's time signature ([beats, unit]). Notes stay where they are in time; patterns keep (at least)
     * their length, rounded up to whole bars of the new signature.
     */
    setTimeSignature(ts) {
      if (!validTimeSig(ts)) { messageDialog('Time signature', 'Use 1–32 beats per bar and a beat unit of 2, 4, 8 or 16.'); return false; }
      const p = store.project;
      if (p.timeSig[0] === ts[0] && p.timeSig[1] === ts[1]) return true;
      store.checkpoint();
      const lens = new Map(p.patterns.map((pat) => [pat, store.patternSteps(pat)]));
      p.timeSig = [ts[0], ts[1]];
      for (const [pat, len] of lens) pat.bars = Math.max(1, Math.ceil(len / store.barSteps - 1e-6));
      store.emit('settings');
      store.emit('patterns');
      store.emit('notes');
      store.emit('playlist');
      return true;
    },

    /**
     * Put a recorded take (AudioBuffer) into the playlist at `step` on the first free track. Stored as a 32-bit float
     * WAV, so nothing is lost. One undo step.
     */
    addAudioTake(buffer, step) { return a.addAudioTakes([{ buffer, step }])[0]; },

    /**
     * Recordings become samples and clips together. The recorder supplies
     * per-pass mutes so seeks and material before a loop remain audible.
     */
    addAudioTakes(takes, mixer = 0) {
      if (!takes.length) return [];
      const { tracks, clips: placed } = store.project.playlist;
      const occupied = new Set(placed.map((c) => c.track));
      const solo = playlistSolo(store.project);
      let stacked = false;
      const clips = store.transaction(() => {
        const names = new Set([...store.samples.values()].map((s) => s.name));
        let n = 1;
        const made = takes.map(({ buffer, step, mute }, i) => {
          while (names.has(`Take ${n}.wav`)) n++;
          const id = store.addSample(`Take ${n++}.wav`, encodeWav(buffer, { float: true }), buffer);
          const start = Math.max(0, Math.round(step * 1e6) / 1e6);
          const len = transport.songTempo.stepsForDuration(start, buffer.duration);
          const free = store.freePlaylistTracks(start, len, { solo });
          // Reuse an existing input lane or route a fresh, untouched lane.
          // A gap on a populated track is never permission to rewire it.
          let track = free.find((i) => tracks[i].mixer === mixer);
          if (track == null) {
            track = free.find((i) => !occupied.has(i) && !tracks[i].mixer);
            if (track != null) tracks[track].mixer = mixer;
          }
          if (track == null) {
            stacked = true;
            const audible = (t) => !t.mute && (!solo || t.solo);
            track = tracks.findLastIndex((t) => audible(t) && t.mixer === mixer);
            if (track === -1) track = free[0] ?? tracks.findLastIndex(audible);
            if (track === -1) track = tracks.length - 1;
          } else if (solo) tracks[track].solo = true;
          occupied.add(track);
          if (/^Track \d+$/.test(tracks[track].name)) tracks[track].name = 'Audio';
          return store.addClip({ type: 'audio', sampleId: id, track, start, len, mute: mute ?? i < takes.length - 1 });
        });
        linkRecordings(store, takes, made);
        return made;
      });
      store.emit('playlist');
      for (const clip of clips) store.emit('sampleReady', clip.sampleId);
      if (stacked && app.wm) messageDialog('Recording saved', 'No free lane with the requested mixer route was available. Check the recording for overlaps, routing and track mutes.');
      return clips;
    },

    /**
     * Write a sliced sampler's slices into the current pattern as notes that play the loop back in time (FL's Slicex
     * "dump score"). Omit bars to estimate the loop length from duration and project tempo.
     */
    slicesToPattern(chId, bars) {
      const pat = store.slicesToPattern(chId, bars);
      if (!pat) messageDialog('Slices to pattern', 'Check that the sample is ready and all slices fit on the keyboard.');
      return pat;
    },

    /**
     * Render playlist clips (pattern or audio) to one new audio clip, like FL Studio's "consolidate": it plays exactly
     * as before (through the mixer and master), the originals are muted, and it is one undo step.
     */
    async renderClipsToAudio(ids, external) {
      const proj = store.project;
      const sel = renderableClips(proj, ids);
      const reject = (text) => {
        if (external) throw new RangeError(text);
        messageDialog('Render to audio', text);
        return null;
      };
      if (!sel.length) return reject('Select an audible pattern or audio clip. Check the track mute and solo buttons.');
      const { start, end } = clipBounds(sel);
      const tail = 2;
      transport.stop();
      const unchanged = watchProject(store);
      const renderStore = store.renderCopy({ mode: 'song' });
      const result = await exportProgress('Render to audio', async (signal, progress) => {
        const buf = await renderSteps(renderStore, end, {
          from: start, tail, limiter: false, only: new Set(sel.map((c) => c.id)), configure: (e) => e.bypassMaster(),
          signal, onProgress: progress('Rendering', 0, 0.85),
        });
        const data = await encodeWavAsync(buf, { float: true, signal, onProgress: progress('Encoding WAV', 0.85, 0.15) });
        return { buf, data };
      }, external);
      if (!result || external?.aborted) return null;
      const { buf, data } = result;
      if (store.project !== proj || !unchanged()) {
        return reject('The arrangement changed during rendering. Your edits are safe. Render the clips again to include them.');
      }
      const live = new Set(proj.playlist.clips);
      if (sel.some((c) => !live.has(c))) return reject('The selected clips have changed. Please try again.');
      const pat = sel.length === 1 && sel[0].type === 'pattern' ? store.pattern(sel[0].pat) : null;
      const name = `${pat ? pat.name : 'Clips'} (audio).wav`;
      const len = new TempoMap(renderStore).stepsForDuration(start, buf.duration);
      const solo = playlistSolo(proj);
      const [track] = store.freePlaylistTracks(start, len, { audio: true, solo });
      if (track == null) return reject('Free an unmuted playlist track routed to the master for the rendered clip.');
      let clip;
      try {
        clip = store.transaction(() => {
          const sampleId = store.addSample(name, data, buf);
          for (const c of sel) c.mute = true;
          const dest = proj.playlist.tracks[track];
          if (solo) dest.solo = true;
          if (/^Track \d+$/.test(dest.name)) dest.name = 'Rendered';
          return store.addClip({ type: 'audio', sampleId, track, start, len, offset: 0 });
        });
      } catch (err) { return reject(err.message); }
      store.emit('playlist');
      store.emit('sampleReady', clip.sampleId);
      return clip;
    },

    /** Create across the selected time range or the arrangement. For an
     * empty song start with one bar at the playhead. */
    createAutomation(target) {
      if (!targetValid(store, target)) return;
      const { loop } = store.project;
      const bar = store.barSteps, end = store.playlistEndStep();
      const range = loop && loop.end > loop.start;
      const start = range ? loop.start : end ? 0 : Math.min(MAX_STEP - bar, Math.floor(transport.startStep / bar) * bar);
      const len = range ? loop.end - loop.start : end || bar;
      const [track] = store.freePlaylistTracks(start, len);
      if (track == null) {
        messageDialog('Create automation', 'Free a playlist track or select a shorter time range.');
        return;
      }
      const value = valueToNorm(store, target, readTarget(store, target));
      const clip = store.transaction(() => {
        const auto = store.addAutomation({ name: describeTarget(store, target), target: { ...target }, value, len });
        auto.followTarget = true;
        return store.addClip({ type: 'auto', autoId: auto.id, track, start, len });
      });
      store.emit('playlist');
      a.revealClip(clip);
      a.openAutomation(clip.autoId);
      return clip;
    },

    placeAutomation(id, { start = transport.startStep, track } = {}) {
      const auto = store.automation(id);
      if (!auto) return;
      const len = auto.len;
      track ??= store.freePlaylistTracks(start, len)[0];
      if (track == null || start < 0 || start + len > MAX_STEP) {
        messageDialog('Place automation', 'Choose another location in the playlist with space for this curve.');
        return;
      }
      const clip = store.transaction(() => store.addClip({ type: 'auto', autoId: id, start, track, len }));
      store.emit('playlist');
      a.revealClip(clip);
      return clip;
    },

    async renameAutomation(id) {
      const auto = store.automation(id);
      if (!auto) return;
      const name = await promptDialog('Rename automation', automationName(store, auto), 'Leave blank to follow the control name.');
      if (name == null || store.automation(id) !== auto) return;
      store.transaction(() => {
        auto.name = name.trim() || describeTarget(store, auto.target);
        if (name.trim()) delete auto.followTarget; else auto.followTarget = true;
      });
      store.emit('playlist');
    },

    async removeAutomation(id) {
      const auto = store.automation(id);
      if (!auto) return;
      const current = watchProject(store);
      const count = store.project.playlist.clips.filter((c) => c.type === 'auto' && c.autoId === id).length;
      const uses = count ? ` and ${count} playlist clip${count === 1 ? '' : 's'}` : '';
      const ok = await confirmDialog('Delete automation', `Delete “${automationName(store, auto)}”${uses}?`, 'Delete');
      if (!ok) return;
      if (!current()) { messageDialog('Delete automation', 'The project changed. Check the curve and its clips before deleting.'); return; }
      store.removeAutomation(id);
    },

    /** Import a .mid file as a new pattern (with its own channels); optionally place it in the playlist. */
    async importMidiFile(file = null, place = null) {
      const { session } = store;
      file ??= await pickFile('.mid,.midi,.rmi,audio/midi');
      if (!file) return null;
      let pat;
      try {
        const midi = parseMidi(await file.arrayBuffer());
        if (session !== store.session) return null;
        pat = importMidiClip(store, midi, { name: file.name.replace(/\.(mid|midi|rmi)$/i, ''), ...place });
      } catch (err) {
        messageDialog('Could not import MIDI file', err.message);
        return null;
      }
      store.emit('channels');
      store.emit('patterns');
      store.emit('selection');
      store.emit('notes');
      store.emit('playlist');
      store.emit('mixer');
      transport.emit('bpm');
      return pat;
    },

    async exportMidi() {
      const song = store.project.mode === 'song';
      await tryFile('Export failed', () => window.studioAPI.writeFile({
        suggestedName: `${store.project.name}.mid`, data: buildMidi(store, { song }), filters: [{ name: 'MIDI file', extensions: ['mid'] }],
      }));
    },

    loadDemo() {
      loadDemo(store, transport);
      store.filePath = null; // Save must not write the demo over the project that was open
      app.autosave?.discard();
    },

    async openDemo() { if (await mayLeave()) a.loadDemo(); },

    /** Mixer tracks worth a stem: anything a channel, a playlist track or a send feeds, or that has effects. */
    stemTracks(p = store.project) {
      const used = new Set();
      for (const c of p.channels) {
        if (c.mixer > 0) used.add(c.mixer);
        for (const pad of c.pads ?? []) if (pad.mixer > 0) used.add(pad.mixer);
      }
      for (const t of p.playlist.tracks) if (t.mixer > 0) used.add(t.mixer);
      p.mixer.forEach((m, i) => {
        if (i === 0) return;
        for (const d of Object.keys(m.sends || {})) used.add(Number(d));
        if (m.fx.some(Boolean)) used.add(i);
      });
      return [...used].filter((i) => i > 0 && i < p.mixer.length).sort((x, y) => x - y);
    },

    async exportOptions() {
      const { session } = store;
      if (app.recorder?.capturing) {
        transport.stop();
        await app.recorder.whenFinished();
        if (store.session !== session) return;
      }
      const unchanged = watchProject(store, { selection: true });
      const choice = await exportDialog(store.renderCopy(), a.stemTracks(), transport.loopEnabled, exportDefaults);
      if (!choice) return;
      if (!unchanged()) {
        messageDialog('Export audio', 'The project changed while you chose your settings. Reopen Export audio to review the new range.');
        return;
      }
      const { format, sampleRate, bits, bitrate, dither, split } = choice;
      exportDefaults = { format, sampleRate, bits, bitrate, dither };
      return split ? a.exportStems(choice) : a.exportAudio(format, choice);
    },

    /** Export one file per used mixer track plus the master. */
    async exportStems(opts = {}) {
      const job = await exportSnapshot(opts);
      if (!job) return null;
      const { plan, snapshot } = job;
      const proj = snapshot.project;
      const tracks = a.stemTracks(proj);
      if (!tracks.length) { messageDialog('Export stems', 'Nothing is routed to a mixer insert, so there are no stems to export.\n\nRoute channels to their own mixer tracks first (channel rack → the track number box).'); return null; }
      const api = window.studioAPI;
      const { session } = store;
      const dir = await tryFile('Export failed', () => api.pickFolder({ title: 'Export stems into…' }));
      if (!dir || store.session !== session) return null;
      const result = await exportProgress('Exporting stems', (signal, progress) =>
        exportStemFiles(snapshot, plan, tracks, {
          signal, exportBatch: api.exportBatch,
          write: (name, data, batch) => api.writeInFolder({ dir, name, data, batch }),
          onProgress: (f, name) => progress(name ? 'Encoding ' + name : `Rendering ${tracks.length} stems`)(f),
        }));
      return result?.files ?? null;
    },

    /** Files dropped anywhere a window did not take them: projects open, MIDI imports, audio becomes samplers. */
    async dropFiles(files) {
      for (const file of files) {
        if (/\.(osp|flp|json)$/i.test(file.name)) { await a.openDroppedProject(file); return; }
      }
      const { session } = store;
      for (const file of files) {
        if (/\.(mid|midi|rmi)$/i.test(file.name)) await a.importMidiFile(file);
        if (session !== store.session) return;
      }
      const audio = files.filter(isAudioFile);
      if (audio.length) await a.addSamplerFromFile(audio);
    },

    async exportWav() { return a.exportAudio('wav'); },
    async exportFlac() { return a.exportAudio('flac'); },
    async exportMp3(bitrate = 320) { return a.exportAudio('mp3', { bitrate }); },

    /** Render the song (or pattern) and save it as WAV, FLAC or MP3 (`opts.bitrate` in kbps). */
    async exportAudio(format = 'wav', opts = {}) {
      const job = await exportSnapshot({ ...opts, format });
      if (!job) return;
      const { plan, snapshot } = job;
      const proj = snapshot.project;
      const data = await exportProgress('Exporting audio', async (signal, progress) => {
        const rendered = await renderExport(snapshot, plan, { signal, onProgress: progress('Rendering', 0, 0.8) });
        const label = format === 'mp3' ? `MP3 (${plan.bitrate} kbps)` : format.toUpperCase();
        return encodeExport(rendered, plan, { signal, onProgress: progress('Encoding ' + label, 0.8, 0.2) });
      });
      if (!data) return;
      const filters = {
        flac: [{ name: 'FLAC audio (lossless)', extensions: ['flac'] }],
        mp3: [{ name: 'MP3 audio', extensions: ['mp3'] }],
      }[format] ?? [{ name: 'WAV audio', extensions: ['wav'] }];
      await tryFile('Export failed', () => window.studioAPI.writeFile({ suggestedName: `${proj.name}.${format}`, data, filters }));
    },

  };
  return a;
}

/** Open the native file picker from the page (no round trip to the native side needed). */
function pickFile(accept) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept });
    input.addEventListener('change', () => resolve(input.files[0] || null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

function loadDemo(store, transport) {
  transport.stop();
  store.resetToDefault();
  const p = store.project;
  p.name = 'Demo beat';
  p.bpm = 124;
  const [kick, clap, hat, snare] = p.channels;
  const bass = store._addChannel({ name: 'Synth Bass', type: 'sf', bank: 0, program: 38, mixer: 5, color: '#c4824f' });
  const keys = store._addChannel({ name: 'Electric Piano', type: 'sf', bank: 0, program: 4, mixer: 6, color: '#5b8bc4' });
  const lead = store._addChannel({ name: 'Vibraphone', type: 'sf', bank: 0, program: 11, mixer: 7, color: '#ae89d3' });
  ['Kick', 'Clap', 'Hat', 'Snare', 'Bass', 'Keys', 'Lead'].forEach((n, i) => { p.mixer[i + 1].name = n; });
  p.mixer[3].vol = 0.7;
  p.mixer[6].fx[0] = { type: 'reverb', params: { ...defaultEffectParams('reverb'), size: 2.6, damp: 0.5, mix: 0.28 }, on: true };
  p.mixer[7].fx[0] = { type: 'delay', params: { ...defaultEffectParams('delay'), time: 363, feedback: 0.42, tone: 4200, mix: 0.3 }, on: true };

  const drums = p.patterns[0];
  drums.name = 'Drums';
  drums.color = '#4eae9e';
  const note = (s, pitch, l = 1, v = 0.8) => ({ p: pitch, s, l, v });
  drums.notes[kick.id] = [0, 4, 8, 12].map((s) => note(s, 60, 1, 0.95));
  drums.notes[clap.id] = [4, 12].map((s) => note(s, 60, 1, 0.85));
  drums.notes[hat.id] = [2, 6, 10, 14].map((s) => note(s, 60, 1, 0.65)).concat([0, 4, 8, 12].map((s) => note(s + 0.5, 60, 1, 0.3)));
  drums.notes[snare.id] = [15].map((s) => note(s, 60, 1, 0.45));

  const mk = (name, color, bars) => { const pat = store._addPattern(name); pat.color = color; pat.bars = bars; return pat; };
  const bassP = mk('Bassline', '#c4824f', 1);
  bassP.notes[bass.id] = [[0, 45, 2], [3, 45, 1], [6, 48, 2], [8, 43, 2], [11, 43, 1], [14, 45, 2]].map(([s, pi, l]) => note(s, pi, l, 0.9));
  const chordsP = mk('Chords', '#5b8bc4', 2);
  const chord = (start, pitches, len) => pitches.map((pi) => note(start, pi, len, 0.7));
  chordsP.notes[keys.id] = [
    ...chord(0, [57, 60, 64], 6), ...chord(8, [57, 60, 64], 4),
    ...chord(16, [53, 57, 60], 6), ...chord(24, [55, 59, 62], 8),
  ];
  const leadP = mk('Lead melody', '#ae89d3', 2);
  leadP.notes[lead.id] = [[0, 72, 2], [2, 71, 2], [4, 69, 4], [10, 67, 2], [12, 69, 3], [16, 65, 2], [18, 67, 2], [20, 69, 4], [26, 72, 2], [28, 71, 4]]
    .map(([s, pi, l]) => note(s, pi, l, 0.8));

  const bar = STEPS_PER_BAR;
  const clip = (pat, track, startBar, bars) => store.addClip({ pat: pat.id, track, start: startBar * bar, len: bars * bar });
  clip(drums, 0, 0, 8);
  clip(bassP, 1, 2, 6);
  clip(chordsP, 2, 4, 4);
  clip(leadP, 3, 6, 2);
  [drums, bassP, chordsP, leadP].forEach((pat, i) => { p.playlist.tracks[i].color = pat.color; });
  p.playlist.tracks[0].name = 'Drums';
  p.playlist.tracks[1].name = 'Bass';
  p.playlist.tracks[2].name = 'Chords';
  p.playlist.tracks[3].name = 'Lead';
  p.selected.pattern = drums.id;
  p.selected.channel = kick.id;
  p.mode = 'song';
  store.finishLoad();
}
