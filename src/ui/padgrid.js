import { clamp, h, noteName } from '../util.js';
import { padAudible, padName, padNumber } from '../audio/pads.js';
import { isAudioFile } from '../samples.js';
import { showMenu } from './menu.js';

const source = 'pads';
const dropTypes = ['text/openstudio-file', 'text/openstudio-sample', 'Files'];
const accepts = (e) => dropTypes.some((t) => e.dataTransfer?.types.includes(t));

// Keep the buttons mounted while changing selection and editing a sound.
// Each finger owns a separate note until its own pointer is released.
export function createPadGrid(app, ch, state, { select, load, menu, edit }) {
  const { input, store, engine } = app;
  const el = h('div', { class: 'dp-grid', role: 'group', 'aria-label': 'Drum pads' });
  const bank = () => state.index & 16;
  const keys = new Map();
  const cells = [];
  const down = (key, index, velocity) => {
    const pad = ch.pads[index];
    if (store.selectedChannel !== ch || !pad.layers.length || keys.has(key)) return;
    keys.set(key, index);
    input.noteOn(source + ':' + key, pad.key, velocity, source);
    cells[index % 16].btn.classList.add('held');
  };
  function up(key) {
    const index = keys.get(key);
    if (!keys.delete(key)) return;
    input.noteOff(source + ':' + key);
    if (![...keys.values()].includes(index)) cells[index % 16].btn.classList.remove('held');
  }
  function stop() {
    for (const key of keys.keys()) up(key);
  }

  function keydown(e, index) {
    const ctrl = e.ctrlKey || e.metaKey;
    const delta = { ArrowUp: 4, ArrowDown: -4, ArrowLeft: -1, ArrowRight: 1 }[e.key];
    let next;
    if (e.altKey) return;
    if (ctrl && ['c', 'v'].includes(e.key.toLowerCase())) edit(e.key.toLowerCase() === 'c' ? 'copy' : 'paste');
    else if (ctrl) return;
    else if (delta) next = clamp(index + delta, bank(), bank() + 15);
    else if (e.key === 'Home') next = bank();
    else if (e.key === 'End') next = bank() + 15;
    else if (e.key === 'PageUp') next = index % 16;
    else if (e.key === 'PageDown') next = index % 16 + 16;
    else if (e.key === 'F2') edit('rename');
    else if (e.key === 'Delete' || e.key === 'Backspace') edit('clear');
    else if (e.key === 'Escape') e.target.blur();
    else if (e.key === ' ' || e.key === 'Enter') {
      if (!e.repeat) down(e.key, index, state.full ? 1 : 0.8);
    } else return;
    e.preventDefault(); e.stopPropagation();
    if (next !== undefined) {
      select(next);
      cells[next % 16].btn.focus();
    }
  }

  for (let i = 0; i < 16; i++) {
    const index = () => bank() + i;
    const slot = h('span'), note = h('span'), name = h('strong'), info = h('span', { class: 'dp-info' });
    const btn = h('button', {
      class: 'dp-cell', style: { gridRow: String(4 - Math.floor(i / 4)), gridColumn: String(i % 4 + 1) },
    }, h('span', { class: 'dp-label' }, slot, note), name, info);
    cells.push({ btn, slot, note, name, info });
    el.append(btn);
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      select(index());
      btn.focus({ preventScroll: true });
      btn.setPointerCapture(e.pointerId);
      const rect = btn.getBoundingClientRect();
      const v = clamp((rect.bottom - e.clientY) / rect.height, 1 / 127, 1);
      down(e.pointerId, index(), state.full || e.shiftKey ? 1 : v);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(type, (e) => up(e.pointerId));
    btn.addEventListener('keydown', (e) => keydown(e, index()));
    btn.addEventListener('keyup', (e) => up(e.key));
    btn.addEventListener('blur', () => { up(' '); up('Enter'); });
    btn.addEventListener('click', (e) => {
      if (e.detail) return;
      select(index());
      down('assistive', index(), state.full ? 1 : 0.8);
      up('assistive');
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      select(index());
      showMenu(menu(), e.clientX, e.clientY, { trigger: btn });
    });
    btn.addEventListener('dragover', (e) => {
      if (!accepts(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      btn.classList.add('drop');
    });
    btn.addEventListener('dragleave', (e) => { if (!btn.contains(e.relatedTarget)) btn.classList.remove('drop'); });
    btn.addEventListener('drop', (e) => {
      btn.classList.remove('drop');
      if (!accepts(e)) return;
      const dt = e.dataTransfer;
      const file = dt.getData('text/openstudio-file');
      const id = dt.getData('text/openstudio-sample');
      const files = file ? [app.browser.audioFile(file)] : id ? [{ id: Number(id) }] : [...dt.files].filter(isAudioFile);
      if (!files.length) return;
      e.preventDefault();
      select(index());
      load(e.shiftKey ? 'append' : 'map', files);
    });
  }

  function refresh() {
    cells.forEach(({ btn, slot, note, name, info }, i) => {
      const index = bank() + i;
      const pad = ch.pads[index];
      const label = padName(store, pad);
      const count = pad.layers.length;
      const selected = state.index === index;
      btn.tabIndex = selected ? 0 : -1;
      btn.dataset.pad = index;
      btn.dataset.hint = count ? 'Play pad · Hit higher for more velocity · Right-click for options' : 'Drop audio to load · Shift-drop to add layers';
      btn.setAttribute('aria-label', [padNumber(index), label || 'Empty', noteName(pad.key), pad.mute ? 'Muted' : '', pad.solo ? 'Solo' : ''].filter(Boolean).join(', '));
      btn.setAttribute('aria-pressed', String(selected));
      btn.style.setProperty('--pad-color', pad.color ?? ch.color);
      btn.classList.toggle('empty', !count);
      btn.classList.toggle('quiet', !!count && !padAudible(ch.pads, pad));
      btn.classList.toggle('learn', state.listen === index);
      slot.textContent = padNumber(index);
      name.textContent = label;
      name.title = label;
      note.textContent = noteName(pad.key);
      info.textContent = [pad.mute ? 'Mute' : pad.solo ? 'Solo' : '', count > 1 ? count + ' layers' : ''].filter(Boolean).join(' · ');
    });
  }

  let previous = 0;
  function update() {
    let mask = 0;
    const now = engine.ctx?.currentTime;
    for (const v of engine.voices) {
      if (v.channelId !== ch.id || v.padKey == null || now < v.t0 || now > Math.min(v.end, v.t0 + 0.14)) continue;
      const i = ch.pads.findIndex((p) => p.key === v.padKey) - bank();
      if (i >= 0 && i < 16) mask |= 1 << i;
    }
    if (mask !== previous) {
      cells.forEach(({ btn }, i) => btn.classList.toggle('playing', !!(mask & (1 << i))));
      previous = mask;
    }
  }
  return { el, refresh, stop, update };
}
