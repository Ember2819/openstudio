import { h } from '../util.js';
import { feedbackSources } from '../audio/routing.js';
import { createKnob } from './knob.js';
import { icon } from './icons.js';
import { showMenuBelow } from './menu.js';
import { enterParameter } from './parameterentry.js';
import { sendMenu, undoGate } from './mixerlogic.js';

export function effectControl(app, cur, meta, size, setParam, knobs) {
  const { store } = app;
  const { track, slot: k } = cur;
  const { key, label } = meta;
  const effect = () => store.project.mixer[track].fx[k];
  const read = () => effect()?.params[key] ?? meta.def;
  const wrap = h('div', { class: 'mx-fx-param', dataset: { param: key } }, h('span', { title: label }, meta.short ?? label));
  const set = (value) => {
    if (!wrap.isConnected || value === read()) return;
    store.checkpoint();
    setParam(key, value);
  };
  if (meta.type === 'track' || meta.type === 'select') {
    const name = (v) => meta.type === 'track' ? `${v} · ${store.project.mixer[v]?.name ?? ''}` : v;
    const text = h('span');
    const sel = h('button', { class: 'dd', 'aria-haspopup': 'menu' }, text, icon('chevronDown'));
    sel.addEventListener('click', () => {
      const make = (v) => ({ label: name(v), checked: read() === v, action: () => set(v) });
      if (meta.type === 'select') { showMenuBelow(sel, meta.options.map(make)); return; }
      const used = store.usedMixerTracks();
      if (app.recorder?.monitorTrack) used.add(app.recorder.monitorTrack);
      const blocked = feedbackSources(store.project.mixer, track);
      const main = [], rest = [];
      for (let v = meta.min; v <= meta.max; v++) {
        if (v === track || blocked.has(v)) continue;
        (used.has(v) ? main : rest).push({ ...make(v), d: v });
      }
      const items = sendMenu(main);
      if (rest.length) items.push({ label: 'Unused inserts', submenu: sendMenu(rest) });
      showMenuBelow(sel, items.length ? items : [{ label: 'No available inputs', disabled: true }]);
    });
    knobs.set(key, {
      setValue(v) {
        const value = name(v);
        if (text.textContent !== value) {
          text.textContent = value;
          sel.setAttribute('aria-label', label + ' · ' + value);
          sel.dataset.hint = label + ' · ' + value;
        }
      },
    });
    wrap.classList.add('fxw-select');
    wrap.append(sel);
  } else {
    const gate = undoGate(store);
    const format = meta.fmt ?? ((v) => String(+v.toFixed(3)));
    const knob = createKnob({
      ...meta, value: read(), size, fmt: format, bipolar: meta.min < 0 && meta.max > 0,
      onStart: gate.arm,
      target: { kind: 'fx', track, slot: k, key },
      onChange: (v) => { if (wrap.isConnected) { gate.commit(); setParam(key, v); } },
    });
    const value = h('button', {
      class: 'fxw-value', 'data-hint': 'Enter an exact value · double-click the knob to reset',
      onClick: () => enterParameter(meta, wrap, read, set),
    });
    knobs.set(key, {
      setValue(v) {
        knob.setValue(v);
        const text = format(v);
        if (value.textContent !== text) {
          value.textContent = text;
          value.setAttribute('aria-label', 'Set ' + label + ' · ' + text);
        }
      },
    });
    wrap.append(knob, value);
  }
  knobs.get(key).setValue(read());
  return wrap;
}
