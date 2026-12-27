import { defaultParams, DRUM_KIT, ENGINES } from '../audio/instruments.js';
import { matchingPreset, presetsFor } from '../presets.js';
import { h } from '../util.js';
import { confirmDialog, messageDialog, promptDialog } from './dialog.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';
import { showToast } from './toast.js';

export async function deletePreset(app, preset) {
  if (!await confirmDialog('Delete saved preset', 'Remove “' + preset.name + '” from your Browser? Channels in existing projects keep their settings.', 'Delete preset')) return;
  try { app.presets.remove(preset); }
  catch (err) { messageDialog('Delete preset', err.message); }
}

async function savePreset(app, ch, current) {
  const patch = { type: ch.type, params: { ...ch.params } };
  const name = await promptDialog('Save ' + ENGINES[ch.type].label + ' preset',
    current?.user ? current.name : ch.name, 'Name in My presets');
  if (name == null) return;
  const match = app.presets.find(ch.type, name);
  if (match?.user && !await confirmDialog('Replace saved preset',
    'Replace “' + match.name + '” in the local Browser? This library change is outside project undo.', 'Replace')) return;
  try {
    const saved = app.presets.save(patch, name, match?.user ? match : null);
    showToast('Saved “' + saved.name + '” in My presets.');
  } catch (err) { messageDialog('Save preset', err.message); }
}

export function loadPreset(app, ch, preset) {
  if (app.store.channel(ch.id) !== ch || preset.type !== ch.type) return false;
  if (preset.user && !app.presets.entries.includes(preset)) { showToast('This preset has changed. Select it again.'); return false; }
  if (!matchingPreset(ch, [preset])) {
    app.store.checkpoint();
    ch.params = { ...preset.params };
    app.store.emit('channelParams', ch.id);
  }
  return true;
}

// A whole kit and a fixed-key percussion channel play different pitches.
// Stepping through kits must keep the current playing mode.
function programs(app, ch) {
  if (ch.type === 'drum') return DRUM_KIT.map(({ name, voice }) => ({ name, patch: { voice }, active: voice === ch.voice }));
  if (ch.type !== 'sf') return presetsFor(app, ch.type);
  const bank = app.actions.catalog();
  if (!bank) return [];
  if (ch.bank !== 128) return bank.families.flatMap((f) => f.presets.map((p) => ({
    category: f.name, name: p.name, active: ch.program === p.program && ch.bank === p.bank,
    patch: { program: p.program, bank: p.bank },
  })));
  if (ch.fixedKey == null) return bank.kits.map((k) => ({
    name: k.name, active: ch.program === k.program, patch: { program: k.program },
  }));
  return bank.kits.flatMap((k) => k.pieces.filter((p) => p.key >= 27).map((p) => ({
    category: k.name, name: p.name, active: ch.program === k.program && ch.fixedKey === p.key,
    patch: { program: k.program, fixedKey: p.key },
  })));
}

export function presetPicker(app, ch, audition) {
  const generator = !!ENGINES[ch.type];
  const initial = generator && { type: ch.type, params: defaultParams(ch.type), name: 'Initial sound' };
  const label = h('span');
  const picker = h('button', { class: 'dd cs-preset', 'aria-haspopup': 'menu', onClick: menu }, label, icon('chevronDown'));
  const previous = h('button', { class: 'tbtn cs-previous', 'data-hint': 'Previous preset · Left', onClick: () => step(-1) }, icon('chevronRight'));
  const next = h('button', { class: 'tbtn cs-next', 'data-hint': 'Next preset · Right', onClick: () => step(1) }, icon('chevronRight'));
  const save = generator && h('button', { class: 'tbtn cs-save', 'data-hint': 'Save preset to Browser', onClick: () => savePreset(app, ch, current) }, icon('save'));
  const el = h('div', { class: 'cs-program', role: 'group', 'aria-label': 'Instrument preset' }, previous, picker, next, save);
  let items, current, anchor;

  function refresh(reload = false) {
    if (reload || !items) items = programs(app, ch);
    if (generator) {
      if (reload || !current || !matchingPreset(ch, [current])) {
        current = matchingPreset(ch, items) ?? matchingPreset(ch, [initial]);
      }
    } else current = items.find((p) => p.active);
    if (current && current !== initial) anchor = current;
    const kit = ch.bank === 128 && current?.category;
    const name = current ? (kit ? kit + ' · ' : '') + current.name : generator ? 'Custom' : 'Instrument';
    if (label.textContent !== name) {
      label.textContent = name;
      picker.title = name;
      picker.setAttribute('aria-label', 'Choose preset · ' + name);
    }
    picker.disabled = !items.length;
    next.disabled = previous.disabled = items.length <= 1;
  }

  function apply(p) {
    if (!p || app.store.channel(ch.id) !== ch) return;
    if (generator) {
      if (!loadPreset(app, ch, p)) return;
      current = anchor = p;
      refresh();
    } else if (p !== current) {
      app.store.checkpoint();
      Object.assign(ch, p.patch, { name: p.name });
      app.store.emit('channels');
      // The SoundFont and drum name also update the rack and title bar.
      if (!el.isConnected) app.wm.get('settings').body.querySelector('.cs-preset')?.focus({ preventScroll: true });
    }
    audition(/bass/i.test(p.category ?? '') && generator ? 48 : ch.rootPitch ?? 60);
  }

  function step(direction) {
    const at = items.indexOf(anchor);
    const index = at < 0 ? (direction > 0 ? 0 : items.length - 1) : (at + direction + items.length) % items.length;
    apply(items[index]);
  }
  function menu() {
    const rows = [], groups = new Map();
    for (const item of items) {
      let list = rows;
      if (item.category) {
        if (!groups.has(item.category)) {
          const submenu = [];
          groups.set(item.category, submenu);
          rows.push({ label: item.category, checked: item.category === current?.category, submenu });
        }
        list = groups.get(item.category);
      }
      list.push({ label: item.name, checked: item === current, action: () => apply(item) });
    }
    if (generator) {
      rows.push({ separator: true }, { label: 'Reset to initial sound', disabled: !!matchingPreset(ch, [initial]), action: () => apply(initial) },
        { label: 'Save preset as…', action: () => savePreset(app, ch, current) });
      if (current?.user) rows.push({ label: 'Delete “' + current.name + '”…', action: () => deletePreset(app, current) });
    }
    showMenuBelow(picker, rows);
  }

  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || !items.length) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') step(e.key === 'ArrowLeft' ? -1 : 1);
    else if (e.key === 'ArrowDown') menu();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  refresh();
  return { el, refresh };
}
