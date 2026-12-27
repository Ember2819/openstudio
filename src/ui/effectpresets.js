import { h } from '../util.js';
import { EFFECT_DEFS, defaultEffectParams } from '../audio/effects.js';
import { compareEffect, effectPresetsFor, effectSettings } from '../effectpresets.js';
import { confirmDialog, messageDialog, promptDialog } from './dialog.js';
import { showMenuBelow } from './menu.js';
import { showToast } from './toast.js';
import { icon } from './icons.js';

export async function deleteEffectPreset(app, item) {
  if (!await confirmDialog('Delete effect preset', 'Remove “' + item.name + '” from the local Browser? Projects keep their settings.', 'Delete preset')) return;
  try { app.effectPresets.remove(item); }
  catch (err) { messageDialog('Delete effect preset', err.message); }
}

export async function saveEffectPreset(app, slot, current) {
  const { type } = slot;
  const patch = { type, params: effectSettings(slot) };
  const name = await promptDialog('Save ' + EFFECT_DEFS[type].name + ' preset',
    current?.user ? current.name : '', 'Name in My presets');
  if (name == null) return;
  const match = app.effectPresets.find(type, name);
  if (match?.user && !await confirmDialog('Replace effect preset',
    'Replace “' + match.name + '” in the local Browser? The change is outside project undo.', 'Replace')) return;
  try {
    const saved = app.effectPresets.save(patch, name, match?.user ? match : null);
    showToast('Saved “' + saved.name + '” in My presets.');
  } catch (err) { messageDialog('Save effect preset', err.message); }
}

/** Keep the menu and switches mounted during edits. A/B, preset loads
 * and reset all update the current slot, so routing and links stay put. */
export function effectPrograms(app, slot, apply) {
  const { type } = slot;
  const label = h('span');
  const picker = h('button', { class: 'dd fx-program', 'aria-haspopup': 'menu', onClick: menu }, label, icon('chevronDown'));
  const previous = h('button', { class: 'tbtn fx-prev', 'aria-label': 'Previous effect preset', 'data-hint': 'Previous preset · Left', onClick: () => step(-1) }, icon('chevronRight'));
  const next = h('button', { class: 'tbtn fx-next', 'aria-label': 'Next effect preset', 'data-hint': 'Next preset · Right', onClick: () => step(1) }, icon('chevronRight'));
  const save = h('button', { class: 'tbtn fx-save', 'aria-label': 'Save effect preset', 'data-hint': 'Save active settings to My presets', onClick: saveAs }, icon('save'));
  const presets = h('div', { class: 'fx-programs', role: 'group', 'aria-label': 'Effect presets' }, previous, picker, next, save);
  const [a, b] = ['A', 'B'].map((name) => h('button', { class: 'btn', 'aria-label': 'Settings ' + name,
    'data-hint': 'Use settings ' + name + ' · Both versions are saved in the project', onClick: () => bank(name) }, name));
  const copy = h('button', { class: 'tbtn fx-copy', onClick: () => bank('copy') }, icon('arrowRight'));
  const compare = h('div', { class: 'fx-compare', role: 'group', 'aria-label': 'Compare effect settings' }, a, copy, b);
  const initial = { name: 'Initial settings', params: effectSettings({ type, params: defaultEffectParams(type) }) };
  const keys = Object.keys(initial.params);
  let current, anchor, items;
  function same(item) { return keys.every((k) => slot.params[k] === item.params[k]); }
  function refresh(reload) {
    if (reload || !items) items = effectPresetsFor(app, type);
    if (reload || !current || !same(current)) {
      current = items.find(same) ?? (same(initial) ? initial : null);
    }
    if (current && current !== initial) anchor = current;
    const name = current?.name ?? 'Custom';
    if (label.textContent !== name) {
      label.textContent = name;
      picker.setAttribute('aria-label', 'Effect preset · ' + name);
      picker.dataset.hint = name + ' · Down to browse presets';
    }
    const isA = slot.compare?.active !== 'B';
    if (a.getAttribute('aria-pressed') !== String(isA)) {
      a.setAttribute('aria-pressed', String(isA));
      b.setAttribute('aria-pressed', String(!isA));
      copy.classList.toggle('reverse', !isA);
      const hint = isA ? 'Copy A to B' : 'Copy B to A';
      copy.setAttribute('aria-label', hint);
      copy.dataset.hint = hint + ' · Replace the other settings';
    }
  }
  function bank(which) {
    if ((slot.compare?.active ?? 'A') === which) return;
    if (!apply(() => compareEffect(slot, which))) return;
    if (which === 'copy') showToast(slot.compare.active === 'A' ? 'Copied A to B.' : 'Copied B to A.');
  }
  function choose(item) {
    if (item.user && !app.effectPresets.entries.includes(item)) { showToast('This preset has changed. Select it again.'); return; }
    if (!same(item) && !apply(() => Object.assign(slot.params, item.params))) return;
    current = item;
    refresh();
  }
  function saveAs() {
    if (presets.isConnected) saveEffectPreset(app, slot, current);
  }
  function step(delta) {
    const at = items.indexOf(anchor);
    const start = at < 0 && delta < 0 ? 0 : at;
    if (items.length) choose(items[(start + delta + items.length) % items.length]);
  }
  function menu() {
    const row = (item) => ({ label: item.name, checked: item === current, action: () => choose(item) });
    const mine = items.filter((item) => item.user).map(row);
    const selected = current;
    showMenuBelow(picker, [
      row(initial),
      ...(mine.length ? [{ title: 'My presets' }, ...mine] : []),
      { title: 'Factory presets' },
      ...items.filter((item) => !item.user).map(row),
      { separator: true }, { label: 'Save preset as…', action: saveAs },
      ...(selected?.user ? [{ label: 'Delete “' + selected.name + '”…', action: () => deleteEffectPreset(app, selected) }] : []),
    ]);
  }
  presets.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') step(e.key === 'ArrowLeft' ? -1 : 1);
    else if (e.key === 'ArrowDown') menu();
    else return;
    e.stopPropagation();
    e.preventDefault();
  });
  refresh();
  return { presets, compare, refresh };
}
