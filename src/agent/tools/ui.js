import { MIXER_TRACKS } from '../../limits.js';
import { arr, bool, choice, int, obj, ref, str } from '../schema.js';
import { automationOf, channelOf, fail } from '../helpers.js';
import { getSelection, setSelection } from '../selection.js';
import { PAGE } from '../read.js';

const TRACK = int('Mixer track, 0 for master', { minimum: 0, maximum: MIXER_TRACKS - 1 });
const GUARDS = {
  expectedRevision: PAGE.expectedRevision,
  expectedSelection: str('Require selectionRevision from get_selection or set_selection', { minLength: 1, maxLength: 128 }),
};

const WINDOWS = ['rack', 'piano', 'playlist', 'mixer', 'browser', 'settings', 'automation'];

export const tools = [
  {
    name: 'show_window',
    title: 'Show or hide a window',
    description: 'Open or close one of the app\'s windows so the user (or a screenshot) can see it: "rack" (channel rack), "piano" (piano roll, shows the selected channel), "playlist", "mixer", "browser" (side panel), "settings" (channel settings, needs `channel`), "automation" (curve editor, needs `automation`).',
    inputSchema: obj({
      window: choice(WINDOWS, 'Which window'),
      visible: bool('true (default) to show, false to hide'),
      channel: ref('Channel (for "settings")'),
      automation: int('Automation id (for "automation")'),
    }, ['window']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Show or hide a window' },
    run(a, app) {
      const show = a.visible ?? true;
      if (a.window === 'browser') {
        if (app.browserVisible() !== show) app.actions.toggleBrowser();
        return { window: 'browser', visible: app.browserVisible() };
      }
      if (show && a.window === 'settings') app.actions.openChannelSettings(channelOf(app.store, a.channel).id);
      else if (show && a.window === 'automation') {
        if (a.automation === undefined) fail('automation needs the automation id');
        app.actions.openAutomation(automationOf(app.store, a.automation).id);
      } else {
        const win = app.wm.get(a.window) ?? fail(`No window "${a.window}"`);
        if (show) win.show(); else win.hide();
      }
      return { window: a.window, visible: !!app.wm.get(a.window)?.visible };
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
