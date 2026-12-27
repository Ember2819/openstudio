import { RECORD_TIMING } from '../audio/record-notes.js';
import { instructions } from './accessibility.js';
import { keymap } from '../keymap.js';
import { h, fmtDb, faderToGain } from '../util.js';
import { icon } from './icons.js';
import { createKnob, hint, showAutomationMenu } from './knob.js';
import { showMenu, showMenuBelow, closeMenus } from './menu.js';
import { createSnapSelect } from './snapselect.js';
import { showToast } from './toast.js';
import { promptDialog } from './dialog.js';
import { T, appearance } from '../theme.js';
import { createScrub } from './scrub.js';
import { controllerLinks, describeLink, unlink } from '../controllers.js';
import { STYLES } from '../agent/music/styles.js';

export function createToolbar(app) {
  const { store, transport, wm, actions } = app;
  // recent projects, kept fresh for the (synchronously built) File menu
  let recentFiles = [];
  const refreshRecent = () => window.studioAPI?.recent?.list().then((l) => { recentFiles = l; }).catch(() => {});
  refreshRecent();
  store.on('project', refreshRecent);
  store.on('project-saved', refreshRecent);
  const recordMenu = () => [
    { label: 'Record on / off', checked: app.transport.recording, action: () => app.transport.setRecording(!app.transport.recording) },
    { separator: true },
    { label: 'Notes into the piano roll', checked: app.transport.recordNotes, action: () => app.transport.setRecordNotes(!app.transport.recordNotes) },
    { label: 'Recover played notes…', action: actions.scoreLog, shortcut: keymap.label('score-log'), hint: 'Open the last 30 minutes of instrument input, even with Record off' },
    { label: 'Note timing', submenu: [
      { title: 'Snap uses the main grid. Line and None are free.' },
      ...RECORD_TIMING.map(([mode, label]) => ({
        label, checked: transport.recordTiming === mode, action: () => transport.setRecordTiming(mode),
      })),
    ] },
    { label: 'Audio into the playlist', checked: transport.recordAudio, action: () => transport.setRecordAudio(!transport.recordAudio) },
    { separator: true },
    { label: 'Set up audio input…', action: actions.inputSetup, shortcut: keymap.label('audio-input') },
    { label: 'Punch in / out at Playlist range', checked: transport.punch, disabled: !transport.hasRange || (transport.playing && transport.recording),
      hint: 'Shift-drag the Playlist ruler to choose a range. Turn on Loop to repeat it.', action: () => transport.setPunch(!transport.punch) },
    { label: 'Count in before recording', shortcut: keymap.label('count-in'),
      checked: !!transport.countIn && !transport.waitForInput, submenu: [
      ...[0, 1, 2, 4].map((bars) => ({
        label: bars ? `${bars} bar${bars === 1 ? '' : 's'}` : 'Off',
        checked: (transport.waitForInput ? 0 : transport.countIn) === bars,
        action: () => transport.setCountIn(bars),
      })),
    ] },
    { label: 'Wait for first note', shortcut: keymap.label('wait-input'), checked: transport.waitForInput,
      action: () => transport.setWaitForInput(!transport.waitForInput) },
  ];
  const root = document.getElementById('toolbar');
  const withKey = (label, id) => {
    const key = keymap.label(id);
    return key ? `${label} (${key})` : label;
  };

  // ------------------------------------------------------------------ menus
  const exportOptions = () => ({ label: 'Export audio…', shortcut: keymap.label('export-options'), action: actions.exportOptions });
  const quickExport = () => [
    { label: 'WAV · 16-bit…', shortcut: keymap.label('export-wav'), action: actions.exportWav },
    { label: 'FLAC · 16-bit…', action: actions.exportFlac },
    { label: 'MP3', submenu: [320, 256, 192].map((kbps) => ({ label: `${kbps} kbps…`, shortcut: kbps === 320 ? keymap.label('export-mp3') : '', action: () => actions.exportMp3(kbps) })) },
    { label: 'Mixer stems · WAV…', shortcut: keymap.label('export-stems'), action: actions.exportStems },
    { label: 'Export MIDI…', action: actions.exportMidi },
  ];
  const menus = {
    FILE: () => [
      { label: 'New project', shortcut: keymap.label('new'), action: actions.newProject },
      { label: 'New from template', submenu: () => Object.entries(STYLES).map(([id, st]) => ({ label: st.name, hint: st.blurb, action: () => actions.newFromTemplate(id) })) },
      { label: 'Open…', shortcut: keymap.label('open'), action: () => actions.openProject() },
      { label: 'Open recent', submenu: () => (recentFiles.length ? [
        ...recentFiles.map((f) => ({ label: f.split(/[\\/]/).pop(), hint: f, action: () => actions.openProject(f) })),
        { separator: true },
        { label: 'Clear the list', action: async () => { recentFiles = await window.studioAPI.recent.clear(); } },
      ] : [{ label: 'No recent projects', disabled: true }]) },
      { separator: true },
      { label: 'Save', shortcut: keymap.label('save'), action: () => actions.saveProject(false) },
      { label: 'Save as…', shortcut: keymap.label('save-as'), action: () => actions.saveProject(true) },
      { label: 'Project backups…', shortcut: keymap.label('backups'), action: actions.projectBackups },
      { separator: true },
      { label: 'Open demo project', action: actions.openDemo },
      { label: 'Import sample…', action: actions.addSamplerFromFile },
      { label: 'Import MIDI file…', action: () => actions.importMidiFile() },
      { separator: true },
      exportOptions(),
      { label: 'Quick export', submenu: quickExport },
      { separator: true },
      { label: 'Quit OpenStudio', action: () => window.studioAPI.requestClose() },
    ],
    EDIT: () => [
      { label: 'Undo', shortcut: keymap.label('undo'), disabled: !store.undoStack.length, action: actions.undo },
      { label: 'Redo', shortcut: keymap.label('redo'), disabled: !store.redoStack.length, action: actions.redo },
      { separator: true },
      { label: 'Clear current pattern', action: actions.clearPattern },
    ],
    ADD: () => [
      { label: 'Add channel', submenu: () => actions.channelMenuItems() },
      { label: 'New pattern', shortcut: keymap.label('new-pattern'), action: () => store.addPattern() },
    ],
    PATTERNS: () => [
      { label: 'New pattern', action: () => store.addPattern() },
      { label: 'Clone pattern', action: () => store.clonePattern(store.project.selected.pattern) },
      { label: 'Rename pattern…', action: actions.renamePattern },
      { label: 'Delete pattern', disabled: store.project.patterns.length < 2, action: () => store.removePattern(store.project.selected.pattern) },
      { separator: true },
      { label: 'Next pattern', shortcut: keymap.label('next-pattern'), action: () => store.stepPattern(1) },
      { label: 'Previous pattern', shortcut: keymap.label('prev-pattern'), action: () => store.stepPattern(-1) },
      { separator: true },
      ...store.project.patterns.map((p) => ({ label: p.name, swatch: p.color, checked: p.id === store.project.selected.pattern, action: () => store.selectPattern(p.id) })),
    ],
    VIEW: () => [
      { label: 'Find a command…', shortcut: keymap.label('find-command'), action: () => actions.findCommand() },
      { separator: true },
      { label: 'Browser', shortcut: keymap.label('browser'), checked: app.browserVisible(), action: actions.toggleBrowser },
      { label: 'Search browser…', shortcut: keymap.label('browser-search'), action: () => app.browser.focusSearch() },
      { label: 'Channel rack', shortcut: keymap.label('rack'), checked: wm.get('rack').visible, action: () => wm.get('rack').toggle() },
      { label: 'Piano roll', shortcut: keymap.label('piano'), checked: wm.get('piano').visible, action: () => wm.get('piano').toggle() },
      { label: 'Playlist', shortcut: keymap.label('playlist'), checked: wm.get('playlist').visible, action: () => wm.get('playlist').toggle() },
      { label: 'Mixer', shortcut: keymap.label('mixer'), checked: wm.get('mixer').visible, action: () => wm.get('mixer').toggle() },
      { separator: true },
      { label: 'Follow playback', checked: app.follow.active(), shortcut: keymap.label('follow'), action: app.follow.toggle },
      { label: 'Playback scrolling', submenu: app.follow.menu },
      { separator: true },
      { label: 'Reset window layout', action: () => wm.resetLayout() },
    ],
    OPTIONS: () => [
      { label: 'Metronome', shortcut: keymap.label('metronome'), checked: transport.metronome, action: () => transport.setMetronome(!transport.metronome) },
      { label: 'Resume held notes on seek', checked: transport.playHeld, action: () => transport.setPlayHeld(!transport.playHeld),
        hint: 'On Play, seek or loop, hear notes that started earlier. Drum hits do not retrigger.' },
      { label: 'Record', submenu: recordMenu },
      { label: 'Typing keyboard to piano', shortcut: keymap.label('typing-piano'), checked: app.ui.typingPiano, action: actions.toggleTypingPiano },
      { label: 'Audio input', submenu: () => {
        const rec = app.recorder;
        const devs = rec?.known ?? [];
        rec?.refreshDevices();
        const sel = store.project.selected.mixer;
        return [
          { label: 'Input levels and routing…', action: actions.inputSetup },
          { label: rec?.monitorTrack != null ? `Stop monitoring (through ${store.project.mixer[rec.monitorTrack].name})` : `Monitor through mixer track “${store.project.mixer[sel].name}”`,
            checked: rec?.monitorTrack != null,
            action: () => rec.setMonitor(rec.monitorTrack != null ? null : sel) },
          { separator: true },
          ...(rec?.capturing ? [{ label: 'Stop recording to switch inputs', disabled: true }] : []),
          { label: 'Default input', disabled: rec?.capturing, checked: !rec?.deviceId, action: () => rec.setDevice('') },
          ...devs.filter((d) => d.id && d.id !== 'default').map((d) => ({ label: d.name, disabled: rec.capturing, checked: rec.deviceId === d.id, action: () => rec.setDevice(d.id) })),
        ];
      } },
      { label: 'MIDI controller links', submenu: () => {
        const links = controllerLinks(store);
        if (!links.length) return [{ label: 'None — right-click a knob → Link to controller…', disabled: true }];
        return [
          ...links.map((l) => ({ label: describeLink(store, l), submenu: [{ label: 'Remove link', action: () => { store.checkpoint(); unlink(store, l.target); store.emit('controllers'); } }] })),
          { separator: true },
          { label: 'Remove all links', action: () => { store.checkpoint(); store.project.controllerLinks = []; store.emit('controllers'); } },
        ];
      } },
      { label: 'MIDI input', submenu: () => {
        const devs = app.midi?.devices?.() ?? [];
        return devs.length ? devs.map((d) => ({ label: d.name, checked: d.on, action: () => app.midi.toggle(d.id) })) : [{ label: app.midi?.error || 'No MIDI devices found', disabled: true }];
      } },
      { separator: true },
      { label: 'Song mode', checked: transport.mode === 'song', action: () => transport.setMode('song') },
      { label: 'Pattern mode', checked: transport.mode === 'pattern', action: () => transport.setMode('pattern') },
    ],
    TOOLS: () => [
      { label: 'Settings…', shortcut: keymap.label('preferences'), action: () => actions.togglePreferences() },
      { separator: true },
      { label: 'Channel settings…', shortcut: keymap.label('channel-settings'), action: () => actions.openChannelSettings(store.selectedChannel?.id) },
      { label: 'Clear current pattern', action: actions.clearPattern },
      { separator: true },
      { label: 'Tap tempo…', shortcut: keymap.label('tap-tempo'), action: actions.tapTempo },
      { label: 'Recover played notes…', action: actions.scoreLog, shortcut: keymap.label('score-log') },
      { label: 'Keep a 30-minute score log', checked: app.input.scoreLog.enabled, action: actions.toggleScoreLog,
        hint: 'Only played notes are held in memory. Switching projects clears the log.' },
      { separator: true },
      { label: 'Auto Mix…', action: actions.autoMix },
      { label: 'Reset mixer', action: actions.resetMixer },
    ],
    HELP: () => [
      { label: 'Keyboard shortcuts', shortcut: keymap.label('help'), action: actions.showShortcuts },
      { label: 'Agents (MCP server)…', action: actions.showAgents },
      { separator: true },
      { label: 'Check for updates…', action: () => actions.checkForUpdates() },
      { label: 'Check for updates on startup', checked: actions.autoCheckUpdates(), action: () => actions.setAutoCheckUpdates(!actions.autoCheckUpdates()) },
      { separator: true },
      { label: 'About OpenStudio', action: actions.showAbout },
    ],
  };

  const menuNames = Object.keys(menus);
  const menuButtons = menuNames.map((name, index) => {
    const b = h('button', { class: 'menu-btn', role: 'menuitem', tabIndex: index ? -1 : 0,
      'aria-haspopup': 'menu', 'aria-expanded': 'false' }, name[0] + name.slice(1).toLowerCase());
    b.addEventListener('focus', () => {
      for (const other of menuButtons) other.tabIndex = other === b ? 0 : -1;
    });
    b.addEventListener('click', (e) => open(b, name, { keyboard: e.detail === 0 }));
    b.addEventListener('pointerenter', () => { if (menuOpen && menuOpen !== b) open(b, name); });
    b.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const move = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: menuButtons.length - 1 };
      if (Object.hasOwn(move, e.key)) menuButtons[(move[e.key] + menuButtons.length) % menuButtons.length].focus();
      else if (['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(e.key)) open(b, name, { keyboard: true, last: e.key === 'ArrowUp' });
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return b;
  });
  let menuOpen = null;
  // a menu-bar menu closes itself once the pointer has been off both its word and its menu (incl. submenus) for a moment
  let leaveTimer = null;
  const onMenuPointerMove = (e) => {
    const over = e.target.closest?.('.menu') || menuButtons.some((b) => b.contains(e.target));
    if (over) { clearTimeout(leaveTimer); leaveTimer = null; } else if (!leaveTimer) leaveTimer = setTimeout(closeMenus, 220);
  };
  function open(btn, name, options) {
    closeMenus();
    menuOpen = btn;
    menuButtons.forEach((m) => m.classList.toggle('open', m === btn));
    showMenuBelow(btn, menus[name](), {
      ...options,
      onSwitch(dir) {
        const next = (menuButtons.indexOf(btn) + dir + menuButtons.length) % menuButtons.length;
        closeMenus();
        menuButtons[next].focus();
        open(menuButtons[next], menuNames[next], { keyboard: true });
      },
      onClose() {
        menuOpen = null;
        menuButtons.forEach((m) => m.classList.remove('open'));
        clearTimeout(leaveTimer);
        leaveTimer = null;
        window.removeEventListener('pointermove', onMenuPointerMove, true);
      },
    });
    window.addEventListener('pointermove', onMenuPointerMove, true);
  }

  // -------------------------------------------------------------- transport
  const patBtn = h('button', { class: 'ps-half', 'data-hint': 'Pattern mode — plays the selected pattern (Ctrl+L)', onClick: () => transport.setMode('pattern') }, 'Pattern');
  const songBtn = h('button', { class: 'ps-half', 'data-hint': 'Song mode — plays the playlist (Ctrl+L)', onClick: () => transport.setMode('song') }, 'Song');
  const modeSwitch = h('div', { class: 'mode-switch', role: 'group', 'aria-label': 'Playback source' }, patBtn, songBtn);

  const restartBtn = h('button', { class: 'tbtn big restart', 'data-hint': 'Back to the start (Home)', onClick: () => transport.restart() }, icon('restart'));
  const playBtn = h('button', { class: 'tbtn big play', 'data-hint': 'Play / Pause (Space)', onClick: () => transport.togglePlay() }, icon('play'));
  const stopBtn = h('button', { class: 'tbtn big stop', 'data-hint': 'Stop — back to where playback started', onClick: () => transport.stop() }, icon('stop'));
  const recBtn = h('button', { class: 'tbtn big rec', 'data-hint': 'Record — notes into the piano roll and / or audio input into the playlist (right-click to choose)', onClick: () => transport.setRecording(!transport.recording) }, icon('record'));
  recBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); const r = recBtn.getBoundingClientRect(); showMenu(recordMenu(), r.left, r.bottom); });
  const recordOptions = h('button', { class: 'tbtn rec-options', 'data-hint': 'Choose what to record', 'aria-haspopup': 'menu',
    onClick: () => showMenuBelow(recordOptions, recordMenu()) }, icon('chevronDown'));
  const typingBtn = h('button', { class: 'tbtn typing-piano', 'aria-label': 'Typing keyboard to piano',
    onClick: () => actions.toggleTypingPiano() }, icon('keys'));
  typingBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenuBelow(typingBtn, actions.scaleMenu());
  });
  const metroBtn = h('button', { class: 'tbtn', 'data-hint': 'Metronome (Ctrl+M)', onClick: () => transport.setMetronome(!transport.metronome) }, icon('metronome'));

  const loopBtn = h('button', { class: 'tbtn', 'data-hint': 'Loop the playlist region (Shift+drag on the playlist ruler to set it)', onClick: () => transport.setLoop(!transport.loopEnabled) }, icon('loop'));

  // tempo
  const tempoVal = h('span', { class: 'tempo-val' }, '130.000');
  const tempoBox = h('div', { class: 'tempo-box', role: 'spinbutton', tabIndex: 0, 'aria-label': 'Tempo in beats per minute', 'aria-valuemin': 10, 'aria-valuemax': 522, 'data-hint': 'Tempo — drag, scroll or double-click to type (BPM); right-click to tap or automate' }, tempoVal, h('span', { class: 'tempo-unit' }, 'BPM'));
  tempoBox.addEventListener('contextmenu', (e) => showAutomationMenu(e, { kind: 'tempo' }, [
    { label: 'Tap tempo…', shortcut: keymap.label('tap-tempo'), action: actions.tapTempo },
    { label: 'Type tempo…', action: typeTempo }, { separator: true },
  ]));
  let tdrag = null;
  let lastTempoEdit = -Infinity, tempoUndo;
  const changeTempo = (bpm, coalesce = false) => {
    const next = Math.min(522, Math.max(10, Math.round(bpm * 1000) / 1000));
    if (!Number.isFinite(next) || next === store.project.bpm) return;
    const now = performance.now();
    if (tdrag) {
      if (!tdrag.changed) store.checkpoint();
      tdrag.changed = true;
    } else if (!coalesce || now - lastTempoEdit > 600 || tempoUndo !== store.undoStack.at(-1)) store.checkpoint();
    tempoUndo = store.undoStack.at(-1);
    lastTempoEdit = coalesce ? now : -Infinity;
    transport.setBpm(next);
  };
  const typeTempo = async () => {
    const session = store.session, before = store.project.bpm;
    const v = await promptDialog('Tempo', String(before), 'Beats per minute (10–522)');
    if (v?.trim() && Number.isFinite(Number(v))) {
      if (session !== store.session || store.project.bpm !== before) return showToast('Tempo changed. Check the current value before editing again.');
      changeTempo(Number(v));
    }
  };
  tempoBox.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    tempoBox.setPointerCapture(e.pointerId);
    tdrag = { y: e.clientY, bpm: store.project.bpm };
  });
  tempoBox.addEventListener('pointermove', (e) => {
    if (!tdrag) return;
    const d = (tdrag.y - e.clientY) / (e.shiftKey ? 12 : 3);
    changeTempo(e.shiftKey ? tdrag.bpm + d * 0.1 : tdrag.bpm + Math.round(d));
  });
  tempoBox.addEventListener('lostpointercapture', () => { tdrag = null; });
  tempoBox.addEventListener('wheel', (e) => {
    e.preventDefault();
    changeTempo(store.project.bpm - Math.sign(e.deltaY) * (e.shiftKey ? 0.1 : 1), true);
  }, { passive: false });
  tempoBox.addEventListener('dblclick', typeTempo);
  tempoBox.addEventListener('keydown', (e) => {
    const delta = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (!delta && e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (delta) changeTempo(store.project.bpm + delta * (e.shiftKey ? 0.1 : 1), true);
    else typeTempo();
  });
  const refreshTempo = (bpm = store.project.bpm) => {
    const value = String(Number(bpm.toFixed(3)));
    if (tempoBox.classList.contains('fractional') !== (value.length > 4)) tempoBox.classList.toggle('fractional', value.length > 4);
    if (tempoVal.textContent !== value) tempoVal.textContent = value;
    if (tempoBox.getAttribute('aria-valuenow') !== value) tempoBox.setAttribute('aria-valuenow', value);
  };
  store.on('project', () => { lastTempoEdit = -Infinity; tdrag = null; });

  // time display
  let timeMode = 'ms';
  try { if (localStorage.getItem('openstudio.clock') === 'bst') timeMode = 'bst'; } catch { /* temporary session */ }
  const timeLabel = h('span', { class: 'time-label' });
  const stateLabel = h('div', { class: 'time-state', role: 'status' }, h('i', { class: 'state-dot' }), h('span', {}, 'Stopped'));
  const timeBig = h('span', { class: 'time-big' }, '0:00');
  const timeSmall = h('span', { class: 'time-small' }, '.00');
  const timeBox = h('button', { class: 'time-box' },
    h('div', { class: 'time-head' }, stateLabel, timeLabel), h('div', { class: 'time-digits' }, timeBig, timeSmall));
  const clockHelp = instructions(timeBox);
  const labelClock = () => {
    timeLabel.textContent = timeMode === 'ms' ? 'Time' : 'Bars';
    timeBox.dataset.mode = timeMode;
    const flip = timeMode === 'ms' ? 'Show bars, beats and ticks' : 'Show minutes, seconds and hundredths';
    timeBox.dataset.hint = flip;
    clockHelp.textContent = flip;
  };
  labelClock();
  timeBox.addEventListener('click', () => {
    timeMode = timeMode === 'ms' ? 'bst' : 'ms';
    labelClock();
    try { localStorage.setItem('openstudio.clock', timeMode); } catch { /* temporary session */ }
  });

  // master meter + voices / memory
  const meterCanvas = h('canvas', { class: 'master-meter', width: 192, height: 28 });
  const meterCtx = meterCanvas.getContext('2d');
  const polyEl = h('span', {}, '0 voices');
  const memEl = h('span', {}, '0 MB');
  const meters = h('div', { class: 'meter-box', 'data-hint': 'Master output level · active voices · memory' },
    meterCanvas, h('div', { class: 'meter-read' }, polyEl, memEl));

  // master controls
  const masterKnob = createKnob({
    value: store.project.mixer[0].vol, min: 0, max: 1, def: 0.8, size: 26, label: 'Master volume',
    fmt: (v) => fmtDb(faderToGain(v)) + ' dB',
    onStart: () => store.checkpoint(),
    target: { kind: 'mixer', track: 0, param: 'vol' },
    onChange: (v) => { store.project.mixer[0].vol = v; store.emit('mixer'); },
  });
  const pitchKnob = createKnob({
    value: store.project.masterPitch, min: -12, max: 12, def: 0, step: 1, size: 26, bipolar: true, label: 'Master pitch',
    fmt: (v) => `${v > 0 ? '+' : ''}${v} semitones`,
    onStart: () => store.checkpoint(),
    onChange: (v) => { store.project.masterPitch = v; },
  });

  // right-hand buttons
  const undoBtn = h('button', { class: 'tbtn', 'data-hint': 'Undo (Ctrl+Z)', onClick: actions.undo }, icon('undo'));
  const redoBtn = h('button', { class: 'tbtn', 'data-hint': 'Redo (Ctrl+Y)', onClick: actions.redo }, icon('redo'));
  const saveBtn = h('button', { class: 'tbtn tb-save', 'aria-label': 'Save project', onClick: () => actions.saveProject(false) },
    icon('save'), h('span', {}, 'Save'));
  const exportBtn = h('button', { class: 'tbtn tb-export', 'aria-label': 'Export options', 'aria-haspopup': 'menu',
    'data-hint': 'Export audio, stems or MIDI', onClick: () => showMenuBelow(exportBtn, [exportOptions(), { separator: true }, ...quickExport()]) },
  icon('export'), h('span', {}, 'Export'), icon('chevronDown'));
  const helpBtn = h('button', { class: 'tbtn tb-help', 'data-hint': 'Keyboard shortcuts (F1)', onClick: actions.showShortcuts }, icon('help'));
  const prefsBtn = h('button', { class: 'tbtn tb-prefs', 'data-hint': 'Settings — themes, colours and wallpaper (Ctrl+,)', onClick: () => actions.togglePreferences() }, icon('gear'));

  const findKey = h('kbd', {}, keymap.label('find-command'));
  keymap.on('change', () => { findKey.textContent = keymap.label('find-command'); });
  const findBtn = h('button', { class: 'find-command', 'aria-haspopup': 'dialog', 'aria-label': 'Find a command or project item',
    'data-hint': 'Find a command or jump to a channel, pattern, mixer track or marker', onClick: () => actions.findCommand() },
  icon('search'), h('span', {}, 'Find command'), findKey);

  const updateBtn = h('button', { class: 'update-pill', 'aria-label': 'Update available', hidden: true, onClick: () => actions.checkForUpdates() }, icon('export'), h('span', {}, 'Update available'));

  const projName = h('span', { class: 'hint-title' }, store.project.name);
  const hintPanel = h('div', { class: 'hint-panel' }, icon('file'), projName, h('i', { class: 'unsaved-dot', 'aria-hidden': 'true' }));

  const snapBtn = createSnapSelect(app);

  // time signature
  const tsBtn = h('button', { class: 'ts-box', 'data-hint': 'Time signature — beats per bar / beat unit' }, '4/4');
  tsBtn.addEventListener('click', () => {
    const [n, d] = store.project.timeSig;
    const pick = (ts) => actions.setTimeSignature(ts);
    showMenuBelow(tsBtn, [
      ...[[4, 4], [3, 4], [2, 4], [5, 4], [6, 4], [7, 4], [6, 8], [7, 8], [9, 8], [12, 8], [5, 8], [2, 2]]
        .map(([a, b]) => ({ label: `${a}/${b}`, checked: a === n && b === d, action: () => pick([a, b]) })),
      { separator: true },
      { label: 'Custom…', action: async () => {
        const v = await promptDialog('Time signature', `${n}/${d}`, 'Beats per bar / beat unit (2, 4, 8 or 16), e.g. 11/8');
        const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(v || '');
        if (m) pick([Number(m[1]), Number(m[2])]);
      } },
    ]);
  });

  const patName = h('span', { class: 'pat-name' }, 'Pattern 1');
  const patSwatch = h('span', { class: 'pat-swatch' });
  const patBox = h('button', { class: 'pat-box', 'data-hint': 'Selected pattern — click to choose, scroll to step through patterns' }, patSwatch, patName, h('span', { class: 'caret' }, '▼'));
  patBox.addEventListener('click', () => {
    showMenuBelow(patBox, [
      ...store.project.patterns.map((p) => ({ label: p.name, swatch: p.color, checked: p.id === store.project.selected.pattern, action: () => store.selectPattern(p.id) })),
      { separator: true },
      { label: 'Rename…', action: actions.renamePattern },
      { label: 'Clone', action: () => store.clonePattern(store.project.selected.pattern) },
      { label: 'Delete', disabled: store.project.patterns.length < 2, action: () => store.removePattern(store.project.selected.pattern) },
    ]);
  });
  patBox.addEventListener('wheel', (e) => { e.preventDefault(); store.stepPattern(Math.sign(e.deltaY)); }, { passive: false });
  const patPrev = h('button', { class: 'tbtn small', 'data-hint': 'Previous pattern', onClick: () => store.stepPattern(-1) }, '◂');
  const patNext = h('button', { class: 'tbtn small', 'data-hint': 'Next pattern', onClick: () => store.stepPattern(1) }, '▸');
  const patAdd = h('button', { class: 'tbtn small', 'data-hint': 'New pattern', onClick: () => store.addPattern() }, icon('plus'));

  const toggles = [
    ['browser', 'browser', 'Browser', 'Browser'],
    ['rack', 'channelrack', 'Channel rack', 'Rack'],
    ['piano', 'pianoroll', 'Piano roll', 'Piano roll'],
    ['playlist', 'playlist', 'Playlist', 'Playlist'],
    ['mixer', 'mixer', 'Mixer', 'Mixer'],
  ].map(([id, glyph, label, short]) => {
    const onClick = () => id === 'browser' ? actions.toggleBrowser() : wm.get(id).toggle();
    const button = h('button', { class: 'tbtn wide', dataset: { panel: id }, 'aria-label': label, onClick },
      icon(glyph, 'lg'), h('span', {}, short));
    return { id, button, label };
  });

  const statusEl = h('div', { class: 'audio-status', 'data-hint': 'Audio device sample rate and output latency' });

  // Give a connected client a stable place in the toolbar after the first
  // request, so the user can check recent actions or pause access mid-render.
  const agentBtn = h('button', { class: 'tb-agent', hidden: true, onClick: actions.showAgents }, 'MCP');
  app.on('agent', (agent) => {
    const sync = () => {
      const active = agent.active.size;
      agentBtn.hidden = !active && !agent.calls && agent.access === 'edit';
      agentBtn.dataset.state = active ? 'busy' : agent.access;
      const state = active ? `${active} running` : { inspect: 'Inspect only', paused: 'Paused', edit: 'Editing allowed' }[agent.access];
      agentBtn.dataset.hint = `MCP · ${state} — Manage access and recent activity`;
      agentBtn.setAttribute('aria-label', `MCP access and activity, ${state}`);
    };
    agent.on('access', sync);
    agent.on('activity', sync);
    sync();
  });

  const scrub = createScrub(app);

  const row1 = h('div', { class: 'tb-row tb-row1' },
    h('div', { class: 'brand' }, icon('studio'), 'OpenStudio'),
    h('div', { class: 'menubar', role: 'menubar', 'aria-label': 'Main menu' }, menuButtons),
    h('div', { class: 'tb-sep' }), hintPanel,
    h('div', { class: 'tb-flex' }), statusEl, agentBtn, updateBtn, findBtn,
    h('div', { class: 'tb-group utilities' }, undoBtn, redoBtn, h('div', { class: 'tb-sep' }), saveBtn, exportBtn, helpBtn, prefsBtn));

  const row2 = h('div', { class: 'tb-row tb-row2' },
    h('div', { class: 'transport', role: 'group', 'aria-label': 'Transport' }, modeSwitch,
      h('div', { class: 'tb-group transport-btns' }, restartBtn, playBtn, stopBtn, recBtn, recordOptions)),
    h('div', { class: 'tb-group timing' }, tempoBox, tsBtn, metroBtn, loopBtn, typingBtn),
    h('div', { class: 'tb-flex clock-zone' }, h('div', { class: 'clock-inner' },
      timeBox, h('div', { class: 'scrub-slot' }, scrub.el))),
    meters, h('div', { class: 'knob-pair' },
      h('div', {}, masterKnob, h('span', {}, 'Vol')), h('div', {}, pitchKnob, h('span', {}, 'Pitch'))),
    snapBtn,
    h('div', { class: 'pat-group', role: 'group', 'aria-label': 'Current pattern' }, patPrev, patBox, patNext, patAdd),
    h('nav', { class: 'tb-group toggles', 'aria-label': 'Studio windows' }, toggles.map((t) => t.button)));

  root.append(row1, row2, clockHelp);

  // global hint wiring
  root.parentElement.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t && t.dataset.hint) hint.set(t.dataset.hint);
  });
  root.parentElement.addEventListener('mouseout', (e) => {
    const t = e.target.closest?.('[data-hint]');
    if (t && !t.contains(e.relatedTarget)) hint.clear();
  });

  // ---------------------------------------------------------------- updates
  const refreshStatic = () => {
    patBtn.classList.toggle('on', transport.mode === 'pattern');
    songBtn.classList.toggle('on', transport.mode === 'song');
    const state = transport.state;
    const active = transport.playing || !!transport.pending;
    playBtn.classList.toggle('on', active);
    playBtn.classList.toggle('paused', state === 'paused');
    if (timeBox.dataset.state !== state) playBtn.replaceChildren(icon(active ? 'pause' : 'play'));
    playBtn.dataset.hint = withKey(transport.pending ? 'Cancel start' : state === 'playing' ? 'Pause' : state === 'paused' ? 'Resume' : 'Play', 'play');
    playBtn.setAttribute('aria-label', playBtn.dataset.hint);
    stopBtn.classList.toggle('active', state !== 'stopped');
    restartBtn.disabled = state === 'stopped' && transport.resumeStep === 0;
    timeBox.dataset.state = state;
    recBtn.classList.toggle('on', transport.recording);
    recBtn.setAttribute('aria-pressed', String(transport.recording));
    const bars = transport.countIn;
    const lead = transport.waitForInput ? 'Wait for first note' : bars ? `Count in ${bars} bar${bars === 1 ? '' : 's'}` : '';
    const sources = [transport.recordNotes && 'notes', transport.recordAudio && 'audio'].filter(Boolean).join(' and ') || 'notes';
    recBtn.dataset.hint = [`${transport.recording ? 'Disarm' : 'Record'} ${sources}`, lead, 'Right-click for options'].filter(Boolean).join(' · ');
    recBtn.setAttribute('aria-label', recBtn.dataset.hint);
    if (lead) recBtn.dataset.lead = transport.waitForInput ? '♪' : String(bars);
    else delete recBtn.dataset.lead;
    updateState();
    metroBtn.classList.toggle('on', transport.metronome);
    loopBtn.classList.toggle('on', transport.loopEnabled);
    typingBtn.classList.toggle('on', !!app.ui.typingPiano);
    const key = app.ui.noteScale;
    const input = [key?.typing && 'typing', key?.midi && 'MIDI', key?.keys && 'roll keys'].filter(Boolean);
    const scale = input.length ? ` · ${key.label} (${input.join(', ')})` : '';
    typingBtn.classList.toggle('scale-input', !!scale);
    typingBtn.setAttribute('aria-label', 'Typing keyboard to piano' + scale);
    typingBtn.dataset.hint = withKey(app.ui.typingPiano ? 'Typing keyboard plays notes' : 'Enable typing keyboard to play notes', 'typing-piano')
      + scale + ' · Right-click for scale settings';
    for (const { id, button, label } of toggles) {
      const on = id === 'browser' ? app.browserVisible() : wm.get(id)?.visible;
      button.classList.toggle('on', !!on);
      button.classList.toggle('current', !!on && wm.active?.id === id);
      button.setAttribute('aria-pressed', String(!!on));
      button.dataset.hint = withKey(label, id);
    }
    for (const b of [patBtn, songBtn, recBtn, metroBtn, loopBtn, typingBtn]) b.setAttribute('aria-pressed', String(b.classList.contains('on')));
    updateHistory();
  };

  function updateHistory() {
    if (undoBtn.disabled !== !store.undoStack.length) undoBtn.disabled = !store.undoStack.length;
    if (redoBtn.disabled !== !store.redoStack.length) redoBtn.disabled = !store.redoStack.length;
  }
  let busyText = '';
  const refreshProject = () => {
    const p = store.project;
    projName.textContent = busyText || p.name;
    hintPanel.classList.toggle('dirty', store.dirty);
    const error = app.autosave?.error;
    hintPanel.classList.toggle('save-warning', !!error);
    hintPanel.dataset.hint = busyText || error || (store.filePath || p.name) + (store.dirty ? ' · Unsaved changes' : '');
    hintPanel.setAttribute('aria-label', hintPanel.dataset.hint);
    const pat = store.currentPattern;
    patName.textContent = pat.name;
    patSwatch.style.background = pat.color;
    refreshTempo();
    tsBtn.textContent = `${p.timeSig[0]}/${p.timeSig[1]}`;
    masterKnob.setValue(p.mixer[0].vol);
    pitchKnob.setValue(p.masterPitch);
    refreshStatic();
  };

  transport.on('change', refreshStatic);
  transport.on('mode', refreshStatic);
  transport.on('bpm', () => refreshTempo());
  const refreshKeys = () => {
    for (const [btn, id, label] of [
      [undoBtn, 'undo', 'Undo'], [redoBtn, 'redo', 'Redo'], [saveBtn, 'save', 'Save project'],
      [helpBtn, 'help', 'Keyboard shortcuts'], [prefsBtn, 'preferences', 'Settings'],
      [restartBtn, 'to-start', 'Back to the start'], [metroBtn, 'metronome', 'Metronome'],
      [patBtn, 'toggle-mode', 'Play the selected pattern'], [songBtn, 'toggle-mode', 'Play the playlist'],
    ]) {
      btn.dataset.hint = withKey(label, id);
      btn.setAttribute('aria-label', label);
    }
    refreshStatic();
  };
  keymap.on('change', refreshKeys);
  refreshKeys();
  wm.on('focus', refreshStatic);
  wm.on('visibility', refreshStatic);
  app.on('typing-piano', refreshStatic);
  app.on('noteScale', refreshStatic);
  app.on('browser', refreshStatic);
  for (const evt of ['project', 'patterns', 'settings']) store.on(evt, refreshProject);
  store.on('selection', () => {
    const pat = store.currentPattern;
    if (patName.textContent !== pat.name) patName.textContent = pat.name;
    patSwatch.style.background = pat.color;
  });
  store.on('mixer', () => masterKnob.setValue(store.project.mixer[0].vol));
  refreshProject();

  let lastMem = -Infinity;
  let tempoAuto = false, meterGradient = null, lastMeter = -Infinity;
  const level = [0, 0];
  appearance.on('change', () => { meterGradient = null; });
  let meterVisible = true;
  new ResizeObserver(([entry]) => { meterVisible = entry.contentRect.width > 0; }).observe(meters);
  function drawMasterMeter(now) {
    if (!meterVisible || meters.hidden || now - lastMeter < 1000 / 40) return;
    lastMeter = now;
    const c = meterCtx;
    const W = meterCanvas.width;
    const peaks = app.engine.readLevels(0);
    if (meterGradient && !peaks[0] && !peaks[1] && !level[0] && !level[1]) return;
    if (!meterGradient) {
      meterGradient = c.createLinearGradient(0, 0, W, 0);
      for (const [at, color] of [[0, T.meter1], [0.75, T.meter2], [0.9, T.meter3], [1, T.meter4]]) meterGradient.addColorStop(at, color);
    }
    for (let ch = 0; ch < 2; ch++) {
      level[ch] = Math.max(peaks[ch], level[ch] * 0.82);
      if (level[ch] < 0.001) level[ch] = 0;
      const db = 20 * Math.log10(Math.max(level[ch], 0.00001));
      const frac = Math.min(1, Math.max(0, (db + 54) / 60));
      const y = ch * 15 + 1;
      c.fillStyle = T.meterBg;
      c.fillRect(0, y, W, 11);
      c.fillStyle = meterGradient;
      c.fillRect(0, y, W * frac, 11);
    }
  }
  const showText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  function updateState() {
    const counting = transport.countdown;
    const before = transport.punchRange && transport.playing && !transport.punching;
    const capturing = transport.recording && transport.playing && !counting && !before;
    const status = counting ? 'Count-in' : transport.pending === 'waiting' ? 'Ready' : transport.pending === 'opening'
      ? 'Opening' : before ? 'Pre-roll' : capturing ? 'Recording' : transport.recording ? 'Armed' : transport.state;
    timeBox.classList.toggle('recording', !!capturing);
    timeBox.classList.toggle('preparing', !!(transport.pending || counting));
    if (stateLabel.lastChild.textContent !== status) stateLabel.lastChild.textContent = status;
  }
  let lastPos, lastMode, lastRev, lastBpm, lastTransportMode, lastLead;
  function update() {
    const pos = transport.playing && transport.effectiveMode === 'pattern' ? transport.patternPosition() : transport.position();
    const count = transport.countdown;
    const lead = count || transport.pending;
    const changed = lastLead !== lead || lastPos !== pos || lastMode !== timeMode || lastRev !== store.rev || lastBpm !== transport.bpm || lastTransportMode !== transport.mode;
    if (changed) {
      lastPos = pos; lastMode = timeMode; lastRev = store.rev; lastBpm = transport.bpm; lastTransportMode = transport.mode;
      if (lastLead !== lead || transport.punch) updateState();
      lastLead = lead;
      if (lead) {
        showText(timeBig, count ? String(count) : lead === 'opening' ? 'Audio input' : 'Play a note');
        showText(timeSmall, '');
      } else if (timeMode === 'ms') {
        const t = transport.formatTime(pos);
        showText(timeBig, `${t.m}:${String(t.s).padStart(2, '0')}`);
        showText(timeSmall, `.${String(t.cs).padStart(2, '0')}`);
      } else {
        const t = transport.formatBst(pos);
        showText(timeBig, `${t.bar}:${String(t.beat).padStart(2, '0')}`);
        showText(timeSmall, `:${String(t.tick).padStart(2, '0')}`);
      }
    }
    // Tempo automation follows the song as it plays.
    const automated = transport.playing && transport.tempo.varies;
    if (automated) refreshTempo(transport.currentBpm());
    else if (tempoAuto) refreshTempo();
    if (tempoAuto !== automated) {
      tempoAuto = automated;
      tempoBox.classList.toggle('automated', automated);
    }
    const voices = app.engine.voiceCount;
    showText(polyEl, `${voices} voice${voices === 1 ? '' : 's'}`);
    const now = performance.now();
    drawMasterMeter(now);
    scrub.update(changed);
    if (now - lastMem > 1000) {
      lastMem = now;
      showText(memEl, performance.memory ? `${Math.round(performance.memory.usedJSHeapSize / 1048576)} MB` : '');
      const ctx = app.engine.ctx;
      const lat = Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000);
      showText(statusEl, `${(ctx.sampleRate / 1000).toFixed(1)} kHz  ·  ${lat || '<10'} ms  ·  ${ctx.state === 'running' ? 'Audio running' : 'Audio suspended'}`);
    }
    updateHistory();
  }

  /** Show a status message (e.g. while rendering) in place of the project name; null clears it. */
  const setBusy = (text) => {
    busyText = text || '';
    refreshProject();
    document.body.classList.toggle('busy', !!text);
  };

  /** Shows (or with null hides) the "Update available" pill; `version` goes into its tooltip. */
  function setUpdateAvailable(version) {
    updateBtn.hidden = !version;
    if (version) updateBtn.dataset.hint = `OpenStudio ${version} is available — click to download and install`;
  }

  return { update, refreshProject, setBusy, setUpdateAvailable, typeTempo };
}
