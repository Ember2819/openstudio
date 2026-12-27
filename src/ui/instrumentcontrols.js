import { h } from '../util.js';
import { PARAM_META } from '../audio/instruments.js';
import { drawbar, instrumentLayout, isDrawbar } from './instrumentlayout.js';
import { createKnob } from './knob.js';
import { enterParameter } from './parameterentry.js';
import { showMenuBelow } from './menu.js';
import { samplerValue } from './samplerwave.js';
import { icon } from './icons.js';

const position = ['start', 'end', 'loopStart', 'loopEnd'];

/** Controls stay mounted while an agent, controller, automation or the
 * sample waveform changes values. A numeric readout doubles as text entry. */
export function instrumentControls(store, ch) {
  const grid = h('div', { class: 'cs-grid' });
  const sync = [];
  const metaList = PARAM_META[ch.type];
  const sampler = ch.type === 'sampler';
  const sliced = sampler && ch.slices?.length;
  const controls = sampler ? ['pitch', 'attack', 'release', 'cutoff', 'gate', 'reverse', 'start', 'end', 'loopStart', 'loopEnd', 'loop']
    .filter((k) => !sliced || (!position.includes(k) && k !== 'loop')).map((k) => metaList.find((m) => m.key === k)) : metaList;
  for (const meta of controls) {
    const { key, label } = meta;
    const item = h('div', { class: 'cs-param', 'data-param': key }, h('span', {}, label));
    grid.append(item);
    const read = () => ch.params[key];
    const set = (input, gesture = false) => {
      if (store.channel(ch.id) !== ch) return;
      const value = sampler ? samplerValue(ch.params, key, input, store.samples.get(ch.sampleId)?.buffer?.length) : input;
      if (!gesture && read() === value) return;
      if (!gesture) store.checkpoint();
      ch.params[key] = value;
      store.dirty = true;
      store.emit('channelParams', ch.id);
    };
    if (meta.type === 'select') {
      const value = h('span');
      const picker = h('button', { class: 'dd', 'aria-haspopup': 'menu', onClick: () => showMenuBelow(picker, meta.options.map((o) =>
        ({ label: meta.labels?.[o] ?? o, checked: read() === o, action: () => set(o) }))) }, value, icon('chevronDown'));
      item.append(picker);
      sync.push(() => {
        value.textContent = meta.labels?.[read()] ?? read();
        picker.setAttribute('aria-label', label + ' · ' + value.textContent);
      });
    } else if (meta.type === 'toggle') {
      const button = h('button', { class: 'btn cs-toggle', 'aria-label': label, onClick: () => set(!read()) });
      item.append(button);
      sync.push(() => {
        button.classList.toggle('on', !!read());
        button.setAttribute('aria-pressed', String(!!read()));
        button.textContent = read() ? 'On' : 'Off';
      });
    } else {
      const format = sampler && position.includes(key) ? (v) => +(100 * v).toFixed(2) + '%' :
        meta.fmt ?? ((v) => String(+v.toFixed(3)));
      const knob = isDrawbar(ch, key) ? drawbar(store, ch, meta, set) : createKnob({
        ...meta, value: read(), fmt: format, size: 36, bipolar: meta.min === -meta.max, onStart: () => store.checkpoint(),
        target: { kind: 'chparam', id: ch.id, key }, onChange: (v) => set(v, true),
      });
      const value = h('button', { class: 'cs-value', 'data-hint': 'Enter an exact value · Double-click the control to reset' });
      value.addEventListener('click', () => enterParameter(meta, item, read, set));
      item.append(knob, value);
      sync.push(() => {
        knob.setValue(read());
        const text = format(read());
        if (value.textContent !== text) {
          value.textContent = text;
          value.setAttribute('aria-label', 'Set ' + label + ' · ' + text);
        }
      });
    }
  }
  const rows = instrumentLayout(store, ch, grid, sync);
  const refresh = () => { for (const fn of sync) fn(); };
  refresh();
  return { grid, refresh, rows, count: controls.length };
}
