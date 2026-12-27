import { h, clamp, fmtDb } from '../util.js';
import { trimQuiet } from '../audio/sampleedit.js';
import { openSampleCopy } from '../samplecopy.js';
import { formatDuration } from '../musicaltime.js';
import { pickerDialog } from './dialog.js';
import { sampleView } from './sampleview.js';
import { samplePreview } from './samplepreview.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';

const button = (glyph, label, action, hint = label) => h('button', {
  class: label ? 'btn' : 'tbtn', 'data-hint': hint, 'aria-label': label || hint, onClick: action,
}, glyph && icon(glyph), label);
const toggle = (name, text, hint) => {
  const input = h('input', { type: 'checkbox', name });
  return { input, el: h('label', { class: 'ex-switch', 'data-hint': hint }, input, text) };
};
const number = (name, min, max, step) => h('input', { type: 'number', name, min, max, step });
const field = (label, control) => h('label', { class: 'ex-field' }, label, control.tagName === 'SELECT'
  ? h('span', { class: 'select-field' }, control) : control);
const option = (value, text) => h('option', { value }, text);
const positionKeys = ['start', 'end', 'fadeIn', 'fadeOut'];
const destName = { sampler: 'This sampler', layer: 'This layer', clip: 'This clip' };

export async function sampleEditor(app, id, target = { kind: 'library' }, external) {
  const copy = await openSampleCopy(app, id, target, external);
  const source = id == null ? external : app.store.samples.get(id);
  const { buffer } = copy;
  const { length, sampleRate: rate } = buffer;
  const stereo = buffer.numberOfChannels === 2;
  const initial = { ...copy.initial, fadeIn: 0, fadeOut: 0, gainDb: 0, invert: false, removeDc: false, normalizeDb: null, channels: 'keep' };
  let state = initial, frames = false, playing, request, cached, saving;
  const undo = [], redo = [];
  const snap = toggle('snap', 'Snap to zero', 'Find a nearby zero crossing while dragging · Alt to bypass');
  const loop = toggle('loop', 'Loop', 'Repeat the audition');
  const view = sampleView(buffer, { read: () => state, change, commit, snap: () => snap.input.checked });

  const previous = button('undo', '', () => history(undo, redo), 'Undo edit · Ctrl+Z');
  const next = button('redo', '', () => history(redo, undo), 'Redo edit · Ctrl+Shift+Z');
  const audition = button('play', 'Play edit', () => play('edit'), 'Play selection with processing · Space');
  audition.classList.add('se-play');
  const compare = button('speaker', 'Original', () => play('source'), 'Audition this range before processing');
  const preview = samplePreview(app.engine, view, () => {
    playing = null;
    audition.classList.remove('on');
    compare.classList.remove('on');
    audition.replaceChildren(icon('play'), 'Play edit');
    compare.replaceChildren(icon('speaker'), 'Original');
  });
  loop.input.addEventListener('change', () => preview.loop(loop.input.checked));
  const duration = h('span', { class: 'se-length' });
  const status = h('span', { class: 'se-status', role: 'status' });
  const units = h('select', { name: 'units', 'aria-label': 'Position units' }, option('ms', 'ms'), option('frames', 'Frames'));
  const positions = positionKeys.map((key) => number(key, 0, length, 1));
  const gain = number('gainDb', -96, 24, 0.1);
  const norm = toggle('normalize', 'Normalize', 'Match the peak across both channels before applying gain');
  const peak = number('normalizeDb', -96, 0, 0.1);
  peak.setAttribute('aria-label', 'Normalize peak in dBFS');
  const invert = toggle('invert', 'Invert', 'Invert the polarity of every channel');
  const dc = toggle('removeDc', 'Remove DC', 'Remove the average offset of each channel');
  const reverse = toggle('reverse', 'Reverse', 'Play the selection backward');
  const channels = h('select', { name: 'channels', disabled: !stereo }, option('keep', stereo ? 'Stereo' : 'Mono'), stereo && [
    option('swap', 'Swap L / R'), option('mono', 'Mix to mono'), option('left', 'Left only'), option('right', 'Right only'), option('side', 'Side only'),
  ]);
  const destination = h('select', { name: 'destination' },
    destName[target.kind] && option(target.kind, destName[target.kind]), option('library', 'Library only'), option('newSampler', 'New sampler'));
  const name = h('input', { type: 'text', name: 'name', maxLength: 160, value: copy.name.slice(0, 160) });
  const apply = h('button', { class: 'btn primary', onClick: save }, 'Create copy');
  const minBtn = button('minus', '', () => view.zoom(2), 'Zoom out');
  const maxBtn = button('plus', '', () => view.zoom(0.5), 'Zoom in');
  const cancel = h('button', { class: 'btn', onClick: () => dialog.close(null) }, 'Cancel');

  const content = h('div', { class: 'se-body' },
    h('div', { class: 'se-top' }, audition, compare, loop.el, h('div', { class: 'se-flex' }),
      previous, next, h('i', { class: 'se-rule' }), minBtn, maxBtn,
      button('fit', 'Selection', () => view.fit(true), 'Zoom to selection · Ctrl+E'), button(null, 'Show all', () => view.fit(false))),
    view.el,
    h('div', { class: 'se-tools' }, duration, h('div', { class: 'se-flex' }), snap.el,
      button(null, 'Trim silence', trim, 'Select audio above −60 dBFS'), button(null, 'Select all', () => change({ start: 0, end: length }), 'Select entire recording · Ctrl+A')),
    h('div', { class: 'se-positions' }, ['Start', 'End', 'Fade in', 'Fade out'].map((label, i) => field(label, positions[i])), field('Units', units), field('Channels', channels)),
    h('div', { class: 'se-processing' }, field('Gain (dB)', gain), h('div', { class: 'se-normalize' }, norm.el, peak, h('span', {}, 'dBFS')), h('div', { class: 'se-flex' }),
      reverse.el, dc.el, invert.el),
    h('div', { class: 'se-output' }, field('Copy name', name), field('Use copy in', destination),
      h('div', { class: 'modal-buttons' }, cancel, apply)),
    h('div', { class: 'se-foot' }, h('span', {}, id == null ? 'Original file stays on disk' : 'Original stays in the project'), status));
  const title = h('div', { class: 'se-heading' }, icon('wave'), 'Sample editor',
    h('span', { class: 'se-name', title: source.name }, source.name),
    h('span', {}, rate / 1000 + ' kHz · ' + (stereo ? 'Stereo' : 'Mono') + ' · ' + formatDuration(buffer.duration)));
  const dialog = pickerDialog(title, content, 'sample-dialog');

  function message(text, warning = false) {
    status.textContent = text;
    status.classList.toggle('warning', warning);
  }
  function showTime() {
    const n = state.end - state.start;
    duration.textContent = `${n.toLocaleString()} frames · ${Number((n * 1000 / rate).toFixed(3))} ms`;
    const display = (value) => frames ? value : Number((value * 1000 / rate).toFixed(3));
    positions.forEach((input, i) => {
      input.max = display(i < 2 ? length : n);
      input.step = frames ? '1' : 'any';
      input.value = display(state[positionKeys[i]]);
    });
  }
  function refresh() {
    showTime();
    previous.disabled = !undo.length;
    next.disabled = !redo.length;
    norm.input.checked = state.normalizeDb != null;
    peak.disabled = !norm.input.checked;
    peak.value = state.normalizeDb ?? -1;
    gain.value = state.gainDb;
    channels.value = state.channels;
    dc.input.checked = state.removeDc;
    invert.input.checked = state.invert;
    reverse.input.checked = state.reverse;
    view.draw();
  }
  function commit(before) {
    if (JSON.stringify(before) !== JSON.stringify(state)) {
      undo.push(before);
      if (undo.length > 100) undo.shift();
      redo.length = 0;
    }
    refresh();
  }
  function invalidate() {
    if (!saving) request?.abort();
    preview.stop();
    cached = null;
    message('');
  }
  function change(patch, transient = false) {
    if (saving) return;
    const before = state;
    const after = { ...before, ...patch };
    const size = after.end - after.start;
    if (size < 1) { refresh(); message('End must be after start.', true); return; }
    for (const key of ['fadeIn', 'fadeOut']) after[key] = clamp(after[key], 0, size);
    state = after;
    invalidate();
    if (transient) refresh();
    else commit(before);
  }
  function history(from, to) {
    if (!from.length || saving) return;
    to.push(state);
    state = from.pop();
    invalidate();
    refresh();
  }
  function trim() {
    try { change(trimQuiet(buffer, state)); }
    catch (err) { message(err.message, true); }
  }
  units.addEventListener('change', () => { frames = units.value === 'frames'; showTime(); });
  for (const [i, el] of positions.entries()) {
    const key = positionKeys[i];
    el.addEventListener('change', () => {
      if (!Number.isFinite(el.valueAsNumber)) { showTime(); return; }
      const frame = Math.round(el.valueAsNumber * (frames ? 1 : rate / 1000));
      change({ [key]: clamp(frame, 0, length) });
    });
  }
  for (const el of [dc.input, invert.input, reverse.input]) el.addEventListener('change', () => change({ [el.name]: el.checked }));
  channels.addEventListener('change', () => change({ channels: channels.value }));
  norm.input.addEventListener('change', () => change({ normalizeDb: norm.input.checked ? -1 : null }));
  for (const el of [gain, peak]) el.addEventListener('change', () => {
    if (!Number.isFinite(el.valueAsNumber)) { refresh(); return; }
    change({ [el.name]: clamp(el.valueAsNumber, +el.min, +el.max) });
  });

  async function process(mode, signal) {
    if (mode === 'edit' && cached) return cached;
    const result = await copy.render(mode === 'source' ? { start: state.start, end: state.end } : state, {
      signal, onProgress: (p) => message('Preparing audio · ' + Math.round(100 * p) + '%'),
    });
    signal.throwIfAborted();
    if (mode === 'edit') cached = result;
    return result;
  }
  async function play(mode) {
    if (saving) return;
    const stop = playing === mode;
    request?.abort();
    preview.stop();
    if (stop) { message(''); return; }
    playing = mode;
    const active = mode === 'edit' ? audition : compare;
    active.classList.add('on');
    active.replaceChildren(icon('stop'), 'Stop');
    const { signal } = request = new AbortController();
    try {
      app.engine.ensure();
      const result = await process(mode, signal);
      signal.throwIfAborted();
      preview.start(result, loop.input.checked);
      const { peak, rms } = result.info;
      message(`Peak ${fmtDb(peak)} dBFS · RMS ${fmtDb(rms)} dBFS`, peak > 1);
    } catch (err) {
      if (!signal.aborted) { preview.stop(); message(err.message, true); }
    }
  }
  async function save() {
    if (saving) return;
    const filename = name.value.trim();
    if (!filename || /[/\\]/.test(filename)) { message('Enter a file name without a path.', true); name.focus(); return; }
    const dest = target.kind === destination.value ? target : { kind: destination.value };
    request?.abort();
    preview.stop();
    saving = true;
    const { signal } = request = new AbortController();
    const disabled = [...content.querySelectorAll('button:enabled, input:enabled, select:enabled')].filter((b) => b !== cancel);
    disabled.forEach((b) => { b.disabled = true; });
    cancel.focus();
    try {
      const result = await process('edit', signal);
      const saved = await copy.publish(result, dest, filename, {
        signal, onProgress: (p) => message('Writing copy · ' + Math.round(100 * p) + '%'),
      });
      dialog.close(saved);
    } catch (err) {
      if (!signal.aborted) message(err.message, true);
      saving = false;
      disabled.forEach((b) => { b.disabled = false; });
    }
  }
  content.addEventListener('keydown', (e) => {
    if (saving || e.altKey) return;
    if (e.target.matches('input[type=number],input[type=text],select')) {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && key === 'z') e.shiftKey ? history(redo, undo) : history(undo, redo);
    else if (ctrl && key === 'y') history(redo, undo);
    else if (ctrl && key === 'a') change({ start: 0, end: length });
    else if (ctrl && key === 'e') view.fit(true);
    else if (!ctrl && key === ' ' && !e.target.matches('input,button:not(.se-play)')) { if (!e.repeat) play('edit'); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const close = app.store.on('project', () => dialog.close(null));
  audition.focus();
  refresh();
  try {
    const saved = await dialog.done;
    if (saved) showToast('Created ' + saved.name);
    return saved;
  } finally {
    close();
    request?.abort();
    preview.stop();
    view.dispose();
  }
}
