import { h, clamp } from '../util.js';
import { SFX } from '../audio/sfx.js';
import { DRAWBARS } from '../audio/synths.js';
import { amplitudeGraph, graphDrag, organGraph, oscillatorGraph, pickGraph, wavetableGraph } from './instrumentgraphs.js';
import { showAutomationMenu } from './knob.js';

const bars = DRAWBARS.map((d) => d.key);
export const isDrawbar = (ch, key) => ch.type === 'organ' && bars.includes(key);

/** Organ footages are pulled down to increase their level. */
export function drawbar(store, ch, meta, set) {
  const { label, key, def } = meta;
  const handle = h('span', { class: 'inst-pull' });
  const el = h('div', { class: 'inst-drawbar', role: 'slider', tabindex: 0, 'aria-label': label + ' drawbar',
    'aria-valuemin': '0', 'aria-valuemax': '8', 'aria-orientation': 'vertical',
    'data-hint': 'Pull down to increase · Double-click to reset' }, handle);
  const change = (delta) => set(clamp(Math.round(ch.params[key]) + delta, 0, 8));
  graphDrag(el, store, ch, (start, rect) => {
    const grab = start.target === handle ? start.clientY - handle.getBoundingClientRect().bottom + 10 : 0;
    return (e) => ({ [key]: clamp(Math.round((e.clientY - rect.top - 10 - grab) / (rect.height - 20) * 8), 0, 8) });
  });
  el.addEventListener('keydown', (e) => {
    const delta = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: -1, ArrowRight: 1, PageUp: -2, PageDown: 2 }[e.key];
    const to = { Home: 0, End: 8, Delete: def, Backspace: def }[e.key];
    if (to == null && delta == null) return;
    e.stopPropagation();
    e.preventDefault();
    if (to != null) set(to);
    else change(delta);
  });
  el.addEventListener('dblclick', () => set(def));
  el.addEventListener('wheel', (e) => { e.preventDefault(); change(Math.sign(e.deltaY)); }, { passive: false });
  el.addEventListener('contextmenu', (e) => showAutomationMenu(e, { kind: 'chparam', id: ch.id, key },
    [{ label: 'Reset to default', action: () => set(def) }]));
  el.setValue = (v) => {
    const n = Math.round(v);
    el.style.setProperty('--bar', n / 8);
    el.setAttribute('aria-valuenow', String(n));
  };
  return el;
}

const labels = {
  synth: { octave2: 'Octave', slope: 'Slope', keytrack: 'Tracking', envAmt: 'Envelope' },
  organ: { perc: 'Harmonic', rotor: 'Speed', rotorDepth: 'Depth' },
  fm: { indexDecay: 'Decay', indexSus: 'Sustain', velSens: 'Velocity', tremRate: 'Rate' },
  wavetable: { table: 'Table', posEnv: 'Depth', posDecay: 'Decay', posLfo: 'LFO depth', lfoRate: 'Rate' },
};

export function instrumentLayout(store, ch, grid, sync) {
  const items = new Map([...grid.children].map((item) => [item.dataset.param, item]));
  const list = (...keys) => keys.map((key) => {
    const item = items.get(key);
    if (labels[ch.type]?.[key]) item.firstChild.textContent = labels[ch.type][key];
    return item;
  });
  const group = (title, ...controls) => h('section', { class: 'inst-group', 'aria-label': title },
    h('h3', {}, title), h('div', { class: 'inst-controls' }, controls));
  const row = (kind, ...groups) => grid.append(h('div', { class: 'inst-row ' + kind }, groups));
  const amp = () => group('Amplitude envelope', amplitudeGraph(store, ch, sync), list('attack', 'decay', 'sustain', 'release'));
  const wave = (key) => {
    const [item] = list(key);
    const picker = item.querySelector('.dd');
    picker.prepend(oscillatorGraph(ch, key, sync));
    item.classList.add('inst-osc');
    return item;
  };
  if (ch.type === 'synth') {
    row('inst-oscillators', group('Oscillators', wave('wave1'), wave('wave2'), list('mix', 'detune', 'octave2')),
      group('Layers', list('sub', 'noise', 'unison', 'spread')));
    row('inst-filter', group('Low-pass filter', list('cutoff', 'res', 'slope', 'keytrack', 'envAmt', 'drive')),
      group('Modulation', list('vibrato', 'wobble', 'lfoRate')));
    row('inst-amp', amp(), group('Voicing', list('mono', 'glide')));
  } else if (ch.type === 'fm') {
    row('inst-fm', group('Operators', list('cratio', 'ratio', 'index', 'ratio2', 'index2')),
      group('Modulation index', list('indexDecay', 'indexSus', 'velSens')));
    row('inst-fm-mix', amp(), group('Output', list('cutoff', 'trem', 'tremRate')));
  } else if (ch.type === 'wavetable') {
    row('inst-morph', group('Wavetable', list('table'), wavetableGraph(store, ch, sync), list('position')),
      group('Position modulation', list('posEnv', 'posDecay', 'posLfo', 'lfoRate')));
    row('inst-table-filter', group('Low-pass filter', list('cutoff', 'res', 'envAmt')), group('Voices', list('unison', 'spread')));
    row('inst-amp', amp());
  } else if (ch.type === 'organ') {
    row('inst-organ', group('Drawbars', list(...bars)), group('Tonewheel', organGraph(ch, sync)));
    row('inst-organ-mix', group('Percussion', list('perc', 'click')), group('Rotary speaker', list('rotor', 'rotorDepth')),
      group('Amplitude', list('attack', 'release')));
  } else if (ch.type === 'pluck') {
    row('inst-string', group('String', pickGraph(store, ch, sync), list('pick', 'bright', 'body')));
    row('inst-string', group('Decay', list('damp', 'decay', 'release')));
  } else if (ch.type === 'sfx') {
    const fixed = h('span', { class: 'inst-fixed' }, 'This one-shot plays at its original length.');
    const length = list('follow', 'length');
    sync.push(() => {
      const sustained = SFX[ch.params.sound]?.sustained;
      fixed.hidden = sustained;
      for (const item of length) item.hidden = !sustained;
    });
    row('inst-fx', group('Source', list('sound', 'pitch', 'tone')), group('Duration', length, fixed));
  } else return 0;
  grid.classList.add('inst-panel');
  return grid.querySelectorAll('.inst-row').length;
}
