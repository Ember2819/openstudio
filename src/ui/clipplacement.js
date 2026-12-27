import { h } from '../util.js';
import { checkedPlacement } from '../clipplacement.js';
import { watchProject } from '../projectio.js';
import { readPosition, formatPosition } from '../musicaltime.js';
import { automationName, describeTarget } from '../automation.js';
import { pickerDialog } from './dialog.js';

/** Include the track number even when several lanes share a custom name. */
export function playlistDestinations(store) {
  return store.project.playlist.tracks.map(({ name }, i) => [i, name === 'Track ' + (i + 1) ? name : (i + 1) + ' · ' + name]);
}

/** Edit arrangement fields without modifying the pattern or curve other clips share. */
export function clipPlacement(store, original, at = {}) {
  const current = watchProject(store), bar = store.barSteps;
  const kind = original?.type ?? 'pattern';
  const isPattern = kind === 'pattern';
  const sources = isPattern ? store.project.patterns : store.project.automations;
  const id = original?.[isPattern ? 'pat' : 'autoId'] ?? store.currentPattern.id;
  const label = (s) => {
    if (isPattern) return s.name;
    const name = automationName(store, s), target = describeTarget(store, s.target);
    return name === target ? name : name + ' · ' + target;
  };
  const size = (s) => isPattern ? store.patternSteps(s) : s.len;
  const select = (name, items, initial) => h('select', { name },
    items.map(([value, name]) => h('option', { value, selected: initial === value }, name)));
  const source = select('source', sources.map((s) => [s.id, label(s)]), id);
  const track = select('track', playlistDestinations(store), original?.track ?? at.track ?? 0);
  const initial = original?.start ?? at.start ?? 0;
  const start = h('input', { type: 'text', name: 'start', value: formatPosition(initial, bar) });
  const number = (name, value) => h('input', { type: 'number', step: 'any', name, value });
  const length = number('length', original?.len ?? size(store.currentPattern));
  const offset = number('offset', original?.offset ?? 0);
  const mute = h('input', { type: 'checkbox', name: 'mute', checked: original?.mute });
  const status = h('div', { class: 'time-count', role: 'status' });
  const apply = h('button', { class: 'btn primary', type: 'submit' }, original ? 'Apply' : 'Place clip');
  const cancel = h('button', { class: 'btn', type: 'button', onClick: () => close(null) }, 'Cancel');
  const row = (title, input) => h('label', { class: 'form-row' }, h('span', {}, title),
    input.tagName === 'SELECT' ? h('span', { class: 'select-field' }, input) : input);
  function fill() {
    length.value = size(sources[source.selectedIndex]);
    offset.value = 0;
    read();
  }
  source.addEventListener('change', () => { if (!original) fill(); });
  const form = h('form', { onInput: read, onSubmit: (e) => { e.preventDefault(); save(); } },
    h('div', { class: 'form-grid' },
      row(isPattern ? 'Pattern' : 'Automation', source), row('Track', track),
      row('Start (bar:step)', start), row('Length (steps)', length), row('Offset (steps)', offset)),
    h('div', { class: 'pl-placement-tools' }, h('label', { class: 'ex-switch' }, mute, 'Mute clip'),
      h('button', { class: 'btn', type: 'button', onClick: fill }, 'Use full length')),
    status, h('div', { class: 'modal-buttons' }, cancel, apply));
  function fail(message) {
    status.textContent = message;
    status.classList.add('invalid');
    apply.disabled = true;
  }
  function read() {
    try {
      const c = checkedPlacement(store, {
        type: kind, source: Number(source.value), track: Number(track.value),
        start: start.value === formatPosition(initial, bar) ? initial : readPosition(start.value, bar),
        len: length.valueAsNumber, offset: offset.valueAsNumber, mute: mute.checked,
      });
      status.classList.remove('invalid');
      status.textContent = 'Ends at ' + formatPosition(c.start + c.len, bar) +
        ' · Source length ' + +size(sources[source.selectedIndex]).toFixed(6) + ' steps';
      apply.disabled = false;
      return c;
    } catch (error) { fail(error.message); }
  }
  function save() {
    if (!current() || original && !store.project.playlist.clips.includes(original))
      return fail('The project changed. Reopen this clip.');
    const next = read();
    if (!next) return;
    try {
      const clip = store.transaction(() => original ? Object.assign(original, next) : store.addClip(next));
      store.emit('playlist');
      close(clip);
    } catch (error) { fail(error.message); }
  }
  const title = original ? (isPattern ? 'Pattern clip' : 'Automation clip') : 'Place pattern';
  const { done, close } = pickerDialog(title, form, 'time-range pl-placement');
  read();
  return done;
}
