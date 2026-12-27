import { clamp, fmtDb, h, noteName } from '../util.js';
import { DRUM_KIT, PARAM_META } from '../audio/instruments.js';
import { LAYER_LIMIT, spreadLayers } from '../audio/pads.js';
import { createKnob } from './knob.js';
import { formDialog } from './dialog.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';
import { pickTrack } from './trackpicker.js';
import { trackLabel } from '../tracksearch.js';

const mix = [
  { key: 'gain', label: 'Gain', min: 0, max: 2, def: 1, fmt: (v) => fmtDb(v) + ' dB' },
  { key: 'pan', label: 'Pan', min: -1, max: 1, def: 0, bipolar: true, fmt: (v) => Math.abs(v) < 0.01 ? 'Center' : Math.round(Math.abs(v) * 100) + (v < 0 ? ' L' : ' R') },
  { key: 'tune', label: 'Tune', min: -24, max: 24, def: 0, bipolar: true, step: 0.01, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' st' },
];
const groups = Array.from({ length: 33 }, (_, i) => [i, i || 'Off']);
const keyChoices = Array.from({ length: 128 }, (_, i) => [i, noteName(i) + ' · ' + i]);
const strip = (...children) => h('div', { class: 'dp-strip' }, ...children);
const field = (label, ...controls) => h('div', { class: 'dp-field' }, h('span', {}, label), strip(controls));
const nameOf = (store, layer) => layer.voice ? DRUM_KIT.find((d) => d.voice === layer.voice)?.name || layer.voice : store.samples.get(layer.sampleId)?.name;
const menuButton = (id, name, items) => h('button', {
  class: 'dd dp-wide', 'data-field': id, 'aria-haspopup': 'menu',
  onClick: (e) => showMenuBelow(e.currentTarget, items()),
}, h('span', {}, name), icon('chevronDown'));

function select(key, label, choices, value, action, hint) {
  return h('span', { class: 'select-field' }, h('select', {
    'aria-label': label, 'data-field': key, 'data-hint': hint,
    onChange: (e) => action(typeof value === 'number' ? +e.target.value : e.target.value),
  }, choices.map(([v, text]) => h('option', { value: String(v), selected: value === v }, text))));
}

function dial(store, meta, value, onChange, target) {
  const readout = h('span', {}, meta.fmt(value));
  const knob = createKnob({
    ...meta, value, target, size: 33, onStart: () => store.checkpoint(),
    onChange: (v) => { readout.textContent = meta.fmt(v); onChange(v); },
  });
  const sync = knob.setValue;
  knob.setValue = (v) => { sync(v); readout.textContent = meta.fmt(knob.value); };
  knob.dataset.field = meta.key;
  return h('div', { class: 'dp-knob' }, h('span', {}, meta.label), knob, readout);
}
const dials = (store, item, patch) => h('div', { class: 'dp-knobs' },
  mix.map((m) => dial(store, m, item[m.key], (v) => patch({ [m.key]: v }, true))));

export function padControls({ store, ch, pad, change, sourceItems, learn }) {
  const layer = pad.layers[0];
  const set = (key) => (v) => change({ [key]: v });
  const follow = trackLabel(ch.mixer, store.project.mixer[ch.mixer].name);
  const output = pad.mixer == null ? 'Kit · ' + follow : trackLabel(pad.mixer, store.project.mixer[pad.mixer].name);
  const destination = h('button', {
    class: 'dd dp-wide', 'data-field': 'mixer', 'aria-haspopup': 'dialog',
    onClick: () => pickTrack(store, 'Pad output', { current: pad.mixer ?? null, follow }, set('mixer')),
  }, h('span', {}, output), icon('chevronDown'));
  const sound = !layer ? 'Load sound…' : pad.layers.length > 1 ? pad.layers.length + ' layers' : nameOf(store, layer);
  return [
    field('Sound', menuButton('sound', sound, () => sourceItems(false))),
    dials(store, pad, change),
    field('MIDI note', select('key', 'MIDI note', keyChoices, pad.key, set('key'), 'Choosing an assigned note swaps the two keys'),
      h('button', { class: 'btn', 'data-field': 'learn', onClick: () => learn(false), 'data-hint': 'Assign the next MIDI note to this pad' }, 'Learn')),
    field('Trigger', select('gate', 'Trigger', [[0, 'One shot'], [1, 'Hold to play']], +pad.gate, (v) => change({ gate: !!v }))),
    strip(field('Cut', select('cut', 'Cut group', groups, pad.cut, set('cut'), 'This pad stops sounds with the same Cut by group')),
      field('Cut by', select('cutBy', 'Cut by group', groups, pad.cutBy, set('cutBy'), 'Stop this sound when a pad with the matching Cut group plays'))),
    field('Output', destination),
  ];
}

export function kitControls({ store, ch, learn, load, refresh }) {
  const toggle = PARAM_META.pads.find((m) => m.type === 'toggle');
  const set = (key, v) => { ch.params[key] = v; store.dirty = true; store.emit('channelParams', ch.id); };
  return [
    h('div', { class: 'dp-knobs' }, PARAM_META.pads.filter((m) => !m.type).map((m) => dial(store, m, ch.params[m.key],
      (v) => set(m.key, v), { kind: 'chparam', id: ch.id, key: m.key }))),
    field('Velocity', select('velocity', toggle.label, [[1, 'Scale volume'], [0, 'Layers only']], +ch.params.velocity, (v) => {
      store.checkpoint(); set('velocity', !!v); refresh();
    })),
    h('p', {}, 'Pitch and filter affect every pad. Attack shapes samples. Release applies to held sounds.'),
    strip(h('button', { class: 'btn dp-wide', onClick: () => learn(true) }, icon('keys'), 'Learn bank'),
      h('button', { class: 'btn dp-wide', onClick: () => load('empty') }, icon('folder'), 'Fill empty')),
    h('p', {}, 'Learn all 16 pads in this bank from a MIDI controller, or load samples into free pads across both banks.'),
  ];
}

function velocityInput(label, key, layer, set) {
  const min = key === 'min' ? 1 : layer.min, max = key === 'min' ? layer.max : 127;
  const input = h('input', { type: 'number', min, max, step: 1, value: layer[key], 'aria-label': label, 'data-field': key });
  input.addEventListener('change', () => {
    const v = input.valueAsNumber;
    input.value = Number.isFinite(v) ? clamp(Math.round(v), min, max) : layer[key];
    if (+input.value !== layer[key]) set({ [key]: +input.value });
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') input.value = layer[key];
    if (e.key === 'Enter' || e.key === 'Escape') input.blur();
  });
  return input;
}

export function layerControls({ store, actions, ch, pad, state, change, changeLayer, sourceItems, refresh }) {
  const { layers } = pad;
  const current = layers[state.layer];
  const add = h('button', {
    class: 'btn', 'data-field': 'add', disabled: layers.length >= LAYER_LIMIT, 'aria-haspopup': 'menu',
    onClick: (e) => showMenuBelow(e.currentTarget, sourceItems(true)),
  }, icon('plus'), 'Add');
  if (!current) return [strip(add, h('span', {}, 'Add a sample or drum voice.')), h('p', {}, 'Stack sounds or split the velocity range between softer and harder hits.')];
  const list = h('div', { class: 'dp-layers', role: 'group', 'aria-label': 'Layers by velocity' }, layers.map((layer, i) =>
    h('button', {
      class: 'dp-layer', 'aria-pressed': String(i === state.layer), 'data-field': 'layer' + i,
      onClick: () => { state.layer = i; refresh(); },
    }, h('span', {}, nameOf(store, layer)),
    h('span', { class: 'dp-band' }, h('i', { style: { left: (layer.min - 1) / 1.27 + '%', width: (layer.max - layer.min + 1) / 1.27 + '%' } })),
    h('span', {}, layer.min + '–' + layer.max))));
  const remove = () => change({ layers: layers.filter((_, i) => i !== state.layer) });
  const trim = async () => {
    const edit = await formDialog('Trim sample', [
      { key: 'start', label: 'Start (%)', min: 0, max: 100, value: current.start * 100 },
      { key: 'end', label: 'End (%)', min: 0, max: 100, value: current.end * 100 },
    ], 'Apply', nameOf(store, current), { element: h('span'), update: (v) => v.start < v.end });
    if (edit && ch.pads[state.index] === pad) changeLayer({ start: edit.start / 100, end: edit.end / 100 });
  };
  return [
    strip(select('mode', 'Play overlapping layers', [['stack', 'Stack'], ['cycle', 'Round robin'], ['random', 'Random']], pad.mode, (mode) => change({ mode })),
      h('button', { class: 'btn', 'data-field': 'spread', disabled: layers.length < 2, 'data-hint': 'Divide the velocity range equally between the layers', onClick: () => change({ layers: spreadLayers(layers) }) }, 'Spread'), add),
    list,
    field('Velocity', velocityInput('Lowest velocity', 'min', current, changeLayer), '–', velocityInput('Highest velocity', 'max', current, changeLayer)),
    dials(store, current, changeLayer),
    strip(current.sampleId != null && [
      h('button', { class: 'tbtn', 'data-field': 'edit', 'data-hint': 'Edit sample', onClick: () =>
        actions.editSample(current.sampleId, { kind: 'layer', channel: ch.id, index: state.index, layer: state.layer }) }, icon('wave')),
      h('button', { class: 'btn', 'data-field': 'trim', onClick: trim }, icon('slice'), 'Trim'),
      h('button', { class: 'btn' + (current.reverse ? ' on' : ''), 'aria-pressed': String(current.reverse), 'data-field': 'reverse', onClick: () => changeLayer({ reverse: !current.reverse }) }, 'Reverse'),
    ], h('div', { class: 'tb-flex' }), h('button', { class: 'btn', 'data-field': 'remove', onClick: remove }, 'Remove')),
  ];
}
