import { h } from '../util.js';
import { COMMANDS, keymap } from '../keymap.js';
import { commandIndex, searchCommands } from '../commandsearch.js';
import { automationName, describeTarget } from '../automation.js';
import { markers } from '../playlistops.js';
import { icon } from './icons.js';
import { pickerDialog } from './dialog.js';
import { closeMenus } from './menu.js';
import { hint } from './knob.js';

const groupIcon = { File: 'file', Transport: 'play', Windows: 'browser', Edit: 'pencil', Patterns: 'pattern' };
const commandIcon = {
  rack: 'channelrack', playlist: 'playlist', piano: 'pianoroll', mixer: 'mixer', preferences: 'gear',
  'browser-search': 'search', 'channel-settings': 'settings', 'new-pattern': 'plus', 'rename-channel': 'pencil',
  'export-options': 'export', 'export-wav': 'export', 'export-mp3': 'export', 'export-stems': 'export', 'save-as': 'save',
  open: 'open', save: 'save', play: 'play', record: 'record', metronome: 'metronome', loop: 'loop',
  undo: 'undo', redo: 'redo', help: 'help', 'to-start': 'restart', 'score-log': 'pianoroll',
};
const aliases = {
  open: 'load import FL Studio flp osp zip', backups: 'restore crash recover autosave history versions',
  'export-options': 'bounce render stems loop range tail sample rate dither wav flac mp3',
  'export-wav': 'render bounce audio', 'export-stems': 'render multitrack split tracks',
  follow: 'autoscroll scrolling playhead continuous scroll lock',
  'tap-tempo': 'BPM tempo tapper speed',
  'score-log': 'MIDI history record dump score log capture retrospective keyboard',
  'toggle-mode': 'pat song', 'browser-search': 'find sample instrument sound preset',
  'channel-settings': 'edit instrument', 'new-pattern': 'create add', preferences: 'options theme keys',
  piano: 'edit notes midi', rack: 'step sequencer drums', playlist: 'arrange song timeline',
  mixer: 'insert levels routing effects', 'to-start': 'rewind home',
};

function entries(app, run) {
  const { store, actions, wm, transport } = app;
  const p = store.project;
  const reveal = (id) => {
    const w = wm.get(id);
    if (w.collapsed) w.toggleCollapse();
    w.show();
  };
  const list = [];
  for (const [id, label, group] of COMMANDS) {
    if (id === 'find-command') continue;
    if ((id === 'undo' && !store.undoStack.length) || (id === 'redo' && !store.redoStack.length)) continue;
    const panel = ['piano', 'rack', 'playlist', 'mixer'].includes(id);
    list.push({ id, group, label, terms: aliases[id], key: keymap.label(id), glyph: commandIcon[id] || groupIcon[group],
      action: panel ? () => reveal(id) : run[id] });
  }
  const add = (id, label, group, glyph, action, terms, color) => list.push({ id, label, group, glyph, action, terms, color });
  add('tempo', 'Set tempo', 'Transport', 'metronome', () => app.toolbar.typeTempo(), 'bpm speed');
  add('demo', 'Open demo project', 'File', 'open', actions.openDemo, 'example song');
  add('open-sample', 'Import sample', 'File', 'wave', () => actions.addSamplerFromFile(), 'audio sampler wav');
  add('drum-pads', 'Add drum pads', 'Add', 'drum', () => actions.addPads(), 'sample kit layers velocity percussion');
  add('drum-pads-load', 'Build a drum kit from samples', 'Add', 'drum', () => actions.addPads('files'), 'pads import audio layer');
  add('open-midi', 'Import MIDI file', 'File', 'piano', () => actions.importMidiFile(), 'load notes');
  add('export-midi', 'Export MIDI', 'File', 'piano', actions.exportMidi, 'save notes');
  add('export-flac', 'Export audio (FLAC)', 'File', 'export', actions.exportFlac, 'render lossless');
  add('clone', 'Clone pattern', 'Patterns', 'pattern', () => store.clonePattern(store.currentPattern.id), 'duplicate');
  add('rename', 'Rename pattern', 'Patterns', 'pencil', actions.renamePattern);
  add('auto-mix', 'Auto Mix', 'Tools', 'mixer', actions.autoMix, 'balance gain levels compare faders routing mix');
  add('arrange', 'Reset window layout', 'Windows', 'browser', () => wm.resetLayout(), 'restore default workspace');
  add('tile', 'Toggle tiling', 'Windows', 'browser', () => app.tiler.toggle(), 'arrange windows');
  add('mcp', 'Agent connections', 'Help', 'settings', actions.showAgents, 'mcp server ai');
  for (const c of p.channels) {
    add('channel-' + c.id, c.name, 'Channel', 'pianoroll', () => {
      store.selectChannel(c.id);
      reveal('piano');
    }, 'piano roll instrument ' + c.type, c.color);
  }
  for (const pat of p.patterns) {
    add('pattern-' + pat.id, pat.name, 'Pattern', 'pattern', () => {
      store.selectPattern(pat.id);
      reveal('rack');
    }, 'channel rack steps', pat.color);
  }
  for (const auto of p.automations) {
    add('automation-' + auto.id, automationName(store, auto), 'Automation', 'fx', () => actions.openAutomation(auto.id),
      'envelope curve ' + describeTarget(store, auto.target), auto.color);
  }
  for (const m of markers(store)) {
    add('marker-' + m.id, m.name, 'Marker', 'playlist', () => {
      transport.seek(m.step);
      reveal('playlist');
    }, 'jump section');
  }
  for (const i of store.usedMixerTracks()) {
    const track = p.mixer[i];
    add('track-' + i, track.name, i ? 'Insert ' + i : 'Master', 'mixer', () => {
      store.project.selected.mixer = i;
      store.emit('mixerSelection');
      reveal('mixer');
    }, 'mixer track ' + i, track.color);
  }
  return list;
}

/** The palette uses the same actions and current bindings as the main keyboard handler. */
export function commandPicker(app, run) {
  let showing = false;
  const recent = [];
  app.store.on('project', (e) => { if (!e?.history) recent.length = 0; });
  return async () => {
    if (showing || document.querySelector('.modal-shade')) return;
    showing = true;
    closeMenus();
    hint.clear();
    const field = h('input', { class: 'cmd-field', type: 'text', role: 'combobox', 'aria-autocomplete': 'list',
      autocomplete: 'off', spellcheck: false, 'aria-controls': 'cmd-options', 'aria-expanded': 'true',
      'aria-label': 'Find commands and project items', placeholder: 'Find a command, channel, pattern or marker…' });
    const results = h('div', { class: 'cmd-results', role: 'listbox', id: 'cmd-options', 'aria-label': 'Matches' });
    const status = h('div', { class: 'cmd-status', role: 'status' });
    const { done, close } = pickerDialog('Find a command or project item', [
      h('div', { class: 'cmd-search' }, icon('search'), field, h('button', { 'aria-label': 'Close command search', onClick: () => close() }, 'Esc')),
      results, status,
    ], 'cmd-dialog');

    let index, rows, current = -1;
    const select = (i) => {
      if (!rows.length) return;
      results.children[current]?.setAttribute('aria-selected', 'false');
      current = (i + rows.length) % rows.length;
      const target = results.children[current];
      field.setAttribute('aria-activedescendant', target.id);
      target.setAttribute('aria-selected', 'true');
      target.scrollIntoView({ block: 'nearest' });
    };
    const paint = () => {
      rows = searchCommands(index, field.value, field.value.trim() ? 60 : 9);
      current = -1;
      field.removeAttribute('aria-activedescendant');
      results.replaceChildren(...rows.map((item, i) => {
        const row = h('div', { class: 'cmd-option', id: 'cmd-option-' + i, role: 'option', 'aria-selected': 'false',
          onPointerdown: (e) => e.preventDefault(), onClick: () => close(item) },
        h('span', { class: 'cmd-symbol', style: { color: item.color || '' } }, icon(item.glyph)),
        h('span', { class: 'cmd-title' }, item.label), h('span', { class: 'cmd-group' }, item.group),
        item.key && h('kbd', {}, item.key));
        return row;
      }));
      status.textContent = rows.length ? '↑ ↓  Navigate     Enter  Run     Esc  Close' : 'No matches. Try a tool name, shortcut or project item.';
      select(0);
    };
    const rebuild = () => {
      const list = entries(app, run);
      const preferred = [...recent, 'piano', 'browser-search', 'new-pattern', 'tempo', 'open-sample', 'export-options', 'mixer', 'preferences', 'demo'];
      const rank = new Map([...new Set(preferred)].map((k, i) => [k, i]));
      list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
      index = commandIndex(list);
      paint();
    };
    field.addEventListener('input', paint);
    field.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') select(current + (e.key === 'ArrowDown' ? 1 : -1));
      else if (e.key === 'Enter') { if (rows[current]) close(rows[current]); }
      else return;
      e.preventDefault();
    });
    const off = ['project', 'channels', 'patterns', 'playlist', 'mixerSelection'].map((event) => app.store.on(event, rebuild));
    let chosen;
    try {
      rebuild();
      chosen = await done;
    } finally {
      showing = false;
      for (const remove of off) remove();
    }
    if (!chosen) return;
    const old = recent.indexOf(chosen.id);
    if (old >= 0) recent.splice(old, 1);
    recent.unshift(chosen.id);
    recent.splice(6);
    return chosen.action();
  };
}
