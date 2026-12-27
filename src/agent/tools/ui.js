import { MIXER_TRACKS } from '../../limits.js';
import { arr, bool, choice, int, obj, ref, str } from '../schema.js';
import { automationOf, channelOf, fail } from '../helpers.js';
import { activeWindow, checkRevision, getSelection, setSelection } from '../selection.js';
import { projectRevision } from '../revision.js';
import { PAGE } from '../read.js';

const TRACK = int('Mixer track, 0 for master', { minimum: 0, maximum: MIXER_TRACKS - 1 });
const GUARDS = {
  expectedRevision: PAGE.expectedRevision,
  expectedSelection: str('Require selectionRevision from get_selection or set_selection', { minLength: 1, maxLength: 128 }),
};

const WINDOWS = ['rack', 'piano', 'playlist', 'mixer', 'browser', 'settings', 'automation', 'effect'];

function windowInfo(app, id, win) {
  const info = { window: id, visible: !!win.visible };
  if (!info.visible) return info;
  info.title = win.title;
  info.collapsed = !!win.collapsed;
  info.maximized = app.wm.tiling ? app.tiler?.fullscreen === id : !!win.maximized;
  const r = win.el?.getBoundingClientRect();
  if (r) info.bounds = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  if (id === 'effect') {
    const target = app.effectWindow?.current();
    if (target) Object.assign(info, { track: target.track, slot: target.slot, type: target.type });
  } else if (id === 'settings') info.channel = app.editors?.settings?.current();
  else if (id === 'automation') info.automation = app.editors?.automation?.current();
  return info;
}

function workspace(app) {
  const windows = [];
  for (const id of WINDOWS) {
    if (id === 'browser') continue;
    const win = app.wm?.get(id);
    if (win) windows.push(windowInfo(app, id, win));
  }
  return {
    revision: projectRevision(app.store), snap: app.ui.snap, tiled: !!app.wm?.tiling,
    active: activeWindow(app), browserVisible: app.browserVisible(), windows,
  };
}

export const tools = [
  {
    name: 'get_workspace',
    title: 'Read the studio workspace',
    description: 'List open and hidden editors, their viewport bounds in CSS pixels, active window, Browser visibility, tiling, snap and the channel, automation or effect being edited. Does not capture an image.',
    inputSchema: obj({ expectedRevision: PAGE.expectedRevision }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Read the studio workspace' },
    run(a, app) { checkRevision(app.store, a.expectedRevision); return workspace(app); },
  },
  {
    name: 'show_window',
    title: 'Show or hide a window',
    description: 'Bring an editor into view or hide it. Use channel for settings, automation for the curve editor, and track plus slot for an effect. Maximize or restore a floating window. Read get_workspace to inspect the result.',
    inputSchema: obj({
      window: choice(WINDOWS, 'Which window'),
      visible: bool('true (default) to show, false to hide'),
      channel: ref('Channel (for "settings")'),
      automation: int('Automation id (for "automation")'),
      track: TRACK, slot: int('Effect slot (0–9) for window effect', { minimum: 0, maximum: 9 }),
      maximized: bool('Maximize or restore the window when showing it in floating mode'),
      expectedRevision: PAGE.expectedRevision,
    }, ['window']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Show or hide a window' },
    run(a, app) {
      checkRevision(app.store, a.expectedRevision);
      const show = a.visible ?? true;
      if (a.maximized != null && (!show || a.window === 'browser' || app.wm?.tiling)) fail('Maximize or restore only when showing a floating editor.');
      if (a.window !== 'effect' && (a.track != null || a.slot != null)) fail('Use track and slot only for the effect window. To select a mixer track, use set_selection.');
      if (a.window === 'browser') {
        if (app.browserVisible() !== show) app.actions.toggleBrowser();
        return { window: 'browser', visible: app.browserVisible() };
      }
      const win = app.wm.get(a.window) ?? fail(`No window "${a.window}"`);
      if (show && a.window === 'effect') {
        if (a.track == null || a.slot == null) fail('To open an effect, supply both track and slot.');
        if (!app.store.project.mixer[a.track].fx[a.slot]) fail('That effect slot is empty. Read get_mixer_track first.');
        app.actions.openEffect(a.track, a.slot);
      } else if (show && a.window === 'settings') app.actions.openChannelSettings(channelOf(app.store, a.channel).id);
      else if (show && a.window === 'automation') {
        if (a.automation === undefined) fail('automation needs the automation id');
        app.actions.openAutomation(automationOf(app.store, a.automation).id);
      } else {
        if (show) win.show(); else win.hide();
      }
      if (a.maximized != null && a.maximized !== win.maximized) win.toggleMaximize();
      return { ...windowInfo(app, a.window, win), revision: projectRevision(app.store) };
    },
  },
  {
    name: 'get_selection',
    title: 'Read editor selections',
    description: 'Read active pattern and channel, selected rack rows and mixer inserts, highlighted piano roll notes and playlist clips. Pages contain notes by source index, then clips by id. Pass selectionRevision as expectedSelection for later pages or filter.selection to edit the highlighted notes.',
    inputSchema: obj({ offset: PAGE.offset, limit: { ...PAGE.limit, default: 128 }, ...GUARDS }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Read editor selections' },
    run: (a, app) => getSelection(app, a),
  },
  {
    name: 'set_selection',
    title: 'Set selection',
    description: 'Choose an active channel, pattern or mixer track and optionally highlight exact notes, clips or groups in the editors. Validate all targets first. Only focus opens an editor. Changing pattern or channel clears piano roll highlights unless noteIndices is supplied.',
    inputSchema: obj({
      channel: ref('Active channel'), pattern: ref('Pattern'), mixerTrack: TRACK,
      rackChannels: arr(ref('Channel'), 'Select these channels together. The first becomes active unless channel is set.', { minItems: 1, maxItems: 10000 }),
      mixerTracks: arr(TRACK, 'Select inserts together, or master alone. The first becomes active unless mixerTrack is set.', { minItems: 1, maxItems: MIXER_TRACKS }),
      noteIndices: arr(int('Source index', { minimum: 0 }), 'Highlighted notes from get_pattern with includeIndices. An empty list clears the highlight.', { maxItems: 10000 }),
      clipIds: arr(int('Playlist clip id'), 'Select these clips exactly, even within groups. An empty list clears the highlight.', { maxItems: 10000 }),
      focus: choice(['rack', 'piano', 'playlist', 'mixer'], 'Open this editor and bring the selection into view'),
      ...GUARDS,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Set selection' },
    run: setSelection,
  },
];
