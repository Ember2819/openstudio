import { h, COLORS, dbToFader, faderToGain, gainToDb } from '../util.js';
import { pickerDialog } from './dialog.js';
import { showToast } from './toast.js';

function entry(title, body, accept, commit) {
  const apply = h('button', { type: 'submit', class: 'btn primary' }, accept);
  const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
  const form = h('form', { class: 'mx-entry' }, body, h('div', { class: 'mx-entry-actions' }, cancel, apply));
  const dialog = pickerDialog(title, form, 'mx-entry-dialog');
  cancel.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    dialog.close();
    commit();
  });
  return form;
}

export function renameInsert(store, i, tracks) {
  const m = store.project.mixer[i];
  const before = m.name;
  const name = h('input', { name: 'track', type: 'text', value: before, required: true, 'aria-label': 'Track name' });
  const colors = [null, ...COLORS];
  if (m.color && !colors.includes(m.color)) colors.push(m.color);
  let chosen = m.color, touched = false;
  const buttons = colors.map((color, index) => {
    const label = color ? `Color ${index}, ${color}` : 'Use source color';
    return h('button', {
      class: 'mx-swatch', type: 'button', style: { '--swatch': color ?? 'var(--inset)' },
      'aria-pressed': String(color === chosen), 'aria-label': label, 'data-hint': label,
      onClick: () => {
        touched = true;
        chosen = color;
        buttons.forEach((btn, k) => btn.setAttribute('aria-pressed', String(k === index)));
      },
    }, color ? '' : 'A');
  });
  const swatches = h('div', { class: 'mx-swatches', role: 'group', 'aria-label': 'Track color' }, buttons);
  entry(i ? 'Rename insert ' + i : 'Rename master', [
    name, h('span', { class: 'mx-entry-note' }, tracks.length > 1 ? `Color all ${tracks.length} selected tracks` : 'Color · A follows the source'),
    swatches,
  ], 'Apply', () => {
    if (store.project.mixer[i] !== m || m.name !== before) return showToast('The mixer track changed. Reopen its settings.');
    store.transaction(() => {
      m.name = name.value.trim() || before;
      if (touched) for (const j of tracks) store.project.mixer[j].color = chosen;
    });
    store.emit('mixer');
  });
}

/** A fader has a separate silence position below its numeric range. */
export function mixerValue(title, value, write, percent = false, note = '') {
  const number = percent ? value * 100 : gainToDb(faderToGain(value));
  const start = Number.isFinite(number) ? Number(number.toFixed(3)) : -96;
  const input = h('input', {
    type: 'number', name: percent ? 'percent' : 'db', min: percent ? 0 : Math.min(start, -96),
    max: percent ? 100 : 6, step: 'any', required: true, value: start, 'aria-label': percent ? 'Wet percentage' : 'Gain in decibels',
  });
  const silence = !percent && h('button', { class: 'btn', type: 'button' }, 'Silence');
  const unity = h('button', { class: 'btn', type: 'button' }, percent ? '100%' : '0 dB');
  let silent = false;
  const form = entry(title, [
    h('div', { class: 'mx-level-row' }, input, percent ? '%' : 'dB', unity, silence),
    note && h('span', { class: 'mx-entry-note' }, note),
  ], 'Set level', () => {
    const next = input.valueAsNumber;
    if (silent) write(0);
    else if (next !== start || !Number.isFinite(number)) write(percent ? next / 100 : dbToFader(next));
  });
  unity.addEventListener('click', () => { input.value = percent ? 100 : 0; form.requestSubmit(); });
  if (silence) silence.addEventListener('click', () => { silent = true; input.value = -96; form.requestSubmit(); });
}
