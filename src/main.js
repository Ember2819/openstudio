import './native.js'; // first: defines window.studioAPI
import { Emitter } from './util.js';
import { Store } from './state.js';
import { EffectPresets } from './effectpresets.js';
import { InstrumentPresets } from './presets.js';
import { Engine, loadSoundfont } from './audio/engine.js';
import { snapSize } from './ui/snap.js';
import { Transport } from './audio/transport.js';
import { WindowManager } from './ui/windows.js';
import { installWorkspace } from './ui/workspace.js';
import { createFollow } from './ui/follow.js';
import { createToolbar } from './ui/toolbar.js';
import { createChannelRack } from './ui/channelrack.js';
import { createPianoRoll } from './ui/pianoroll.js';
import { createPlaylist } from './ui/playlist.js';
import { createMixer } from './ui/mixer.js';
import { createEffectWindow } from './ui/fxwindow.js';
import { showToast } from './ui/toast.js';
import { linkFor, unlink, describeLink } from './controllers.js';
import { automationName, describeTarget, sameTarget } from './automation.js';
import { createBrowser } from './ui/browser.js';
import { createUpdater } from './ui/updater.js';
import { createSettings } from './ui/settings.js';
import { createAutomationEditor } from './ui/autoeditor.js';
import { setAutomationHandler, setControllerHandler } from './ui/knob.js';
import { createActions } from './actions.js';
import { installShortcuts } from './shortcuts.js';
import { installAudioRecording } from './audiorecording.js';
import { createInput } from './input.js';
import { messageDialog } from './ui/dialog.js';
import { initMidi } from './midi.js';
import { installAutosave } from './autosave.js';
import { installAgent } from './agent/index.js';
import { appearance } from './theme.js';
import { createPreferences } from './ui/prefs.js';
import { Tiler } from './ui/tiling.js';
import { createWelcome } from './ui/welcome.js';

// colours first, so nothing is ever drawn with an unthemed palette
appearance.apply();

// ---------------------------------------------------------------- splash / init screen
// The splash lives in index.html so it is on screen the moment the window opens; the boot
// stages below update its status line and fade it out once the app is really ready.
const splash = document.getElementById('splash');
const splashStatus = document.getElementById('splash-status');
const splashSay = (text) => { if (splashStatus) splashStatus.textContent = text; };
let splashGone = false;
function splashDone() {
  if (splashGone || !splash) return;
  splashGone = true;
  splashSay('Ready');
  splash.classList.add('gone');
  // first-run dialogs (autosave recovery, the welcome tour) wait for the splash to fade
  // so they are never hidden behind it
  setTimeout(async () => {
    splash.remove();
    await app.autosave?.offerRecovery();
    if (!app.store.dirty) welcome.maybeShow();
  }, 160);
}
splashSay('Building the interface…');


const app = new Emitter();
app.store = new Store();
app.presets = new InstrumentPresets();
app.effectPresets = new EffectPresets();
window.addEventListener('storage', (e) => {
  for (const library of [app.presets, app.effectPresets]) {
    if (e.key == null || e.key === library.key) library.reload();
  }
});
app.engine = new Engine(app.store);
app.transport = new Transport(app.store, app.engine);
app.wm = new WindowManager(document.getElementById('desktop'));
app.ui = { snap: 'line' };
app.transport.recordGrid = () => app.ui.snap === 'line' ? 0 : snapSize(app.ui.snap, 0, app.store.beatSteps, app.store.barSteps);
app.browserVisible = () => !document.getElementById('browser').classList.contains('collapsed');
app.actions = createActions(app);
app.input = createInput(app);
app.appearance = appearance;

// the toolbar must exist first so windows are laid out against the real desktop size
app.follow = createFollow(app.transport);
app.toolbar = createToolbar(app);
const updater = createUpdater(app);
app.actions.checkForUpdates = () => updater.check();
app.actions.autoCheckUpdates = updater.autoCheck;
app.actions.setAutoCheckUpdates = updater.setAutoCheck;
const settings = createSettings(app);
app.actions.openChannelSettings = settings.open;
app.browser = createBrowser(app);
const rack = createChannelRack(app);
app.rackSelection = rack.selection;
const playlist = createPlaylist(app);
app.actions.revealClip = playlist.reveal;
const autoEditor = createAutomationEditor(app);
app.actions.openAutomation = autoEditor.open;
setAutomationHandler({
  create: app.actions.createAutomation,
  existing: (target) => app.store.project.automations.filter((a) => sameTarget(a.target, target)).map((a) => ({
    label: automationName(app.store, a), swatch: a.color, action: () => autoEditor.open(a.id),
  })),
});
// MIDI controller links: learn binds the next CC that moves (src/controllers.js)
app.controllers = { pending: null, lastMove: 0 };
app.store.on('project', () => app.controllers.cancelLearn?.());
setControllerHandler({
  learn(target) {
    if (!app.midi?.access) { messageDialog('Link to controller', app.midi?.error ? `MIDI is not available: ${app.midi.error}` : 'No MIDI input is available yet.'); return; }
    app.controllers.cancelLearn?.();
    app.controllers.pending = target;
    const toast = showToast(`Move a knob, fader or slider on your MIDI controller to link it to ${describeTarget(app.store, target)}…`, {
      action: 'Cancel', timeout: 0, onAction: () => app.controllers.cancelLearn?.(),
    });
    app.controllers.cancelLearn = () => {
      toast.close();
      app.controllers.pending = app.controllers.onLearned = app.controllers.cancelLearn = null;
    };
    app.controllers.onLearned = (l) => { app.controllers.cancelLearn(); showToast(`Linked: ${describeLink(app.store, l)}`); };
  },
  linked: (target) => { const l = linkFor(app.store, target); return l ? `CC ${l.cc}` : null; },
  unlink(target) { app.store.checkpoint(); unlink(app.store, target); app.store.emit('controllers'); },
});
const piano = createPianoRoll(app);
const mixer = createMixer(app);
app.editors = { rack, playlist, piano, mixer, settings, automation: autoEditor };
app.effectWindow = createEffectWindow(app);
app.actions.openEffect = (track, slot) => app.effectWindow.open(track, slot);
installShortcuts(app);
installAudioRecording(app);
// files dropped outside the windows that take them (playlist, channel rack, piano roll, settings)
window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.files?.length) return;
  e.preventDefault();
  app.actions.dropFiles([...e.dataTransfer.files]);
});
installWorkspace(app);
app.tiler = new Tiler(app);
const prefs = createPreferences(app);
app.prefs = prefs;
app.actions.togglePreferences = prefs.toggle;
initMidi(app);
app.toolbar.refreshProject();
app.autosave = installAutosave(app);
window.studioAPI?.watchClose(() => app.actions.exit(window.studioAPI.exit));
const welcome = createWelcome(app);

splashSay('Loading instruments…');
// watchdog: never leave the init screen up if something below never settles
setTimeout(splashDone, 30000);
loadSoundfont().then(() => {
  app.store.emit('soundfontReady');
  app.store.emit('notes');
  splashDone();
}).catch((err) => {
  console.error('Could not load the instrument bank', err);
  messageDialog('Instrument bank not found', 'OpenStudio could not load its sound library, so instruments will be silent.\n\nRun "npm run assets" in the project folder to download it, then restart the app.');
  splashDone();
});

const panels = [rack, playlist, piano, mixer, settings, app.effectWindow, autoEditor];

let lastDirty = app.store.dirty;
function frame() {
  // edits only set store.dirty, so keep the "unsaved" markers in step here
  if (app.store.dirty !== lastDirty) { lastDirty = app.store.dirty; syncTitle(); app.toolbar.refreshProject(); }
  app.toolbar.update();
  for (const p of panels) p.update?.();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// window title follows the project name
const syncTitle = () => window.studioAPI?.setTitle(`${app.store.dirty ? '*' : ''}${app.store.project.name} — OpenStudio`);
app.store.on('project', syncTitle);
syncTitle();

// MCP: lets AI agents drive the project through the native MCP server (src/agent)
installAgent(app);

window.openstudio = app; // handy for debugging from devtools
