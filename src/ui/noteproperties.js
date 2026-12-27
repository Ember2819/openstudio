import { h, MAX_PITCH, noteName } from '../util.js';
import { noteFields, updateNote } from '../pianoedit.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';

const expression = [
  ['v', 'Velocity', 0, 100, '%', 78],
  ['pan', 'Pan', -100, 100, '%', 0],
  ['fine', 'Fine pitch', -120, 120, 'ct', 0],
  ['mx', 'Mod X', -100, 100, '%', 0],
  ['my', 'Mod Y', -100, 100, '%', 0],
];

/** A single-note draft. Only Apply hands a replacement back to the editor. */
export async function noteDialog({ note, barSteps, instrument, pattern, preview, creating = false }) {
  const original = noteFields(note, barSteps);
  const fields = new Map();
  const error = h('div', { class: 'np-error', role: 'alert' });
  const field = (key, label, props = {}) => {
    const control = h('input', {
      type: 'number', name: key, 'aria-label': label, step: 'any', required: true,
      ...props, value: String(original[key]),
    });
    fields.set(key, control);
    return control;
  };
  const pitch = h('select', { name: 'p', 'aria-label': 'Pitch' }, Array.from({ length: MAX_PITCH + 1 }, (_, p) =>
    h('option', { value: String(p), selected: original.p === p }, noteName(p))));
  fields.set('p', pitch);
  const timing = h('div', { class: 'np-timing' },
    h('label', {}, 'Pitch', h('span', { class: 'select-field' }, pitch)),
    h('label', {}, 'Bar', field('bar', 'Bar', { min: 1, step: 1 })),
    h('label', {}, 'Step', field('step', 'Step', { min: 1 })),
    h('label', {}, 'Length (steps)', field('length', 'Length in steps', { min: 0 })));
  const rows = expression.map(([key, label, min, max, unit, def]) => {
    const value = field(key, label + ' in ' + (unit === '%' ? 'percent' : 'cents'), { min, max });
    const slider = h('input', {
      type: 'range', 'aria-label': label, min, max, value: String(original[key]), step: 1,
      'data-hint': label + ' · Double-click to reset',
    });
    const reflect = () => {
      if (value.value !== '') slider.value = value.value;
      const pos = 100 * (+slider.value - min) / (max - min);
      const center = min < 0 ? 50 : 0;
      range.style.setProperty('--start', Math.min(pos, center) + '%');
      range.style.setProperty('--width', Math.abs(pos - center) + '%');
      let text = value.value + ' ' + unit;
      if (key === 'pan') text = +value.value === 0 ? 'Center' : Math.abs(+value.value) + '% ' + (+value.value > 0 ? 'right' : 'left');
      slider.setAttribute('aria-valuetext', text);
    };
    const range = h('div', { class: 'np-range' + (min < 0 ? ' centered' : '') }, slider);
    slider.addEventListener('input', () => { value.value = slider.value; reflect(); });
    slider.addEventListener('dblclick', () => { value.value = String(def); reflect(); });
    value.addEventListener('input', reflect);
    reflect();
    return h('div', { class: 'np-row' }, h('span', {}, label), range, value, h('span', { class: 'np-unit' }, unit));
  });
  const flag = (key, label) => {
    const input = h('input', { type: 'checkbox', name: key, checked: original[key] });
    fields.set(key, input);
    return h('label', {}, input, label);
  };

  function draft() {
    const values = {};
    for (const [key, el] of fields) {
      if (!el.validity.valid) {
        el.setAttribute('aria-invalid', 'true');
        el.focus();
        error.textContent = el.getAttribute('aria-label') + ' · ' + el.validationMessage;
        return null;
      }
      values[key] = el.type === 'checkbox' ? el.checked : Number(el.value);
    }
    try { return updateNote(note, barSteps, values); }
    catch (err) { error.textContent = err.message; return null; }
  }
  const cancel = h('button', { type: 'button', class: 'btn', onClick: () => dialog.close(null) }, 'Cancel');
  const apply = h('button', { type: 'submit', class: 'btn primary' }, creating ? 'Add note' : 'Apply');
  const listen = h('button', {
    type: 'button', class: 'btn np-listen', 'data-hint': 'Hear the pitch and expression even if muted or set to slide',
    onClick: () => { const next = draft(); if (next) preview(next); },
  }, icon('speaker'), 'Preview');
  const form = h('form', { class: 'np-form', noValidate: true }, h('div', { class: 'np-context' }, instrument, ' · ', pattern),
    timing, h('div', { class: 'np-expression' }, rows),
    h('div', { class: 'np-flags' }, flag('sl', 'Slide'), flag('m', 'Muted')), error,
    h('div', { class: 'modal-buttons' }, listen, cancel, apply));
  form.addEventListener('input', (e) => { e.target.removeAttribute('aria-invalid'); error.textContent = ''; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const next = draft();
    if (next) dialog.close(next);
  });
  const dialog = pickerDialog(creating ? 'Add note' : 'Note properties', form, 'note-properties');
  return dialog.done;
}
