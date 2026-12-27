import { h } from '../util.js';
import { MAX_STEP } from '../timeline.js';
import { formatPosition, readPosition, formatDuration } from '../musicaltime.js';
import { pickerDialog } from './dialog.js';

/** Edit the two ends together. The right edge is also the first step left untouched. */
export function timeRangeDialog(range, bar, tempo) {
  const start = h('input', { type: 'text', name: 'start', value: formatPosition(range.start, bar) });
  const end = h('input', { type: 'text', name: 'end', value: formatPosition(range.end, bar) });
  const result = h('div', { class: 'time-count', role: 'status' });
  const cancel = h('button', { class: 'btn', type: 'button', onClick: () => close(null) }, 'Cancel');
  const apply = h('button', { class: 'btn primary', type: 'submit' }, 'Set range');
  const row = (label, input) => h('label', { class: 'form-row' }, h('span', {}, label), input);
  const form = h('form', { onSubmit: (e) => { e.preventDefault(); const range = read(); if (range) close(range); }, onInput: read },
    h('div', { class: 'form-note' }, 'Enter a bar or a bar and step. For example, 2:3 is step 3 of bar 2.'),
    h('div', { class: 'form-grid' }, row('Start', start), row('End, exclusive', end)),
    result, h('div', { class: 'modal-buttons' }, cancel, apply));
  function read() {
    const a = readPosition(start.value, bar), b = readPosition(end.value, bar);
    const valid = a >= 0 && b <= MAX_STEP && b > a + 0.001;
    start.setAttribute('aria-invalid', String(!Number.isFinite(a)));
    end.setAttribute('aria-invalid', String(!Number.isFinite(b) || b <= a + 0.001));
    apply.disabled = !valid;
    result.classList.toggle('invalid', !valid);
    if (!valid) {
      result.textContent = Number.isFinite(a + b) ? 'Choose an end after the start.' : 'Check the bar and step numbers.';
      return null;
    }
    const steps = b - a;
    const units = steps % bar === 0 ? steps / bar + (steps === bar ? ' bar' : ' bars')
      : Number(steps.toFixed(6)) + (steps === 1 ? ' step' : ' steps');
    result.textContent = units + '  ·  ' + formatDuration(tempo.timeAt(b) - tempo.timeAt(a));
    return { start: a, end: b };
  }
  read();
  const { done, close } = pickerDialog('Playlist time range', form, 'time-range');
  return done;
}
