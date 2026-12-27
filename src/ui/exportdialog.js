import { h, clamp } from '../util.js';
import { exportPlan } from '../audio/export.js';
import { MP3_BITRATES } from '../audio/mp3.js';
import { formatDuration, formatPosition, readPosition } from '../musicaltime.js';
import { pickerDialog } from './dialog.js';
import { exportOverview } from './exportoverview.js';
import { icon } from './icons.js';

const option = (value, label, disabled = false) => h('option', { value: String(value), disabled }, label);
function select(name, label, options, value) {
  const field = h('select', { name, 'aria-label': label }, options);
  if (value != null) field.value = String(value);
  return field;
}
function field(label, control) {
  return h('label', { class: 'ex-field' }, label,
    control.tagName === 'SELECT' ? h('span', { class: 'select-field' }, control) : control);
}
function toggle(name, label, checked, hint) {
  const control = h('input', { name, type: 'checkbox', checked });
  return { control, label: h('label', { class: 'ex-switch', 'data-hint': hint }, control, label) };
}

export async function exportDialog(store, tracks, loopEnabled, defaults = {}) {
  const p = store.project;
  const songEnd = store.playlistEndStep();
  const loop = p.loop && p.loop.start < p.loop.end && p.loop.start < songEnd ? p.loop : null;
  const source = select('source', 'Source', [
    option('song', 'Song · ' + p.name, !songEnd), option('loop', 'Playlist loop', !loop),
    h('optgroup', { label: 'Patterns' }, p.patterns.map((pat) => option(pat.id, 'Pattern · ' + pat.name))),
  ], p.mode === 'pattern' || !songEnd ? store.currentPattern.id : loopEnabled && loop ? 'loop' : 'song');
  const output = select('output', 'Output', [
    option('mix', 'Master only'),
    option('stems', tracks.length ? `Master + ${tracks.length} mixer ${tracks.length === 1 ? 'track' : 'tracks'}` : 'No mixer tracks in use', !tracks.length),
  ]);
  const format = select('format', 'Format', ['wav', 'flac', 'mp3'].map((f) => option(f, f.toUpperCase())), defaults.format || 'wav');
  const rate = select('sampleRate', 'Sample rate', [32000, 44100, 48000, 88200, 96000].map((f) => option(f, f / 1000 + ' kHz')), defaults.sampleRate ?? 44100);
  const depth = select('bits', 'Bit depth', [option(16, '16-bit PCM'), option(24, '24-bit PCM'), option(32, '32-bit float')], defaults.bits ?? 16);
  const bitrate = select('bitrate', 'Bitrate', MP3_BITRATES.map((n) => option(n, n + ' kbps')), defaults.bitrate ?? 320);
  const dither = toggle('dither', 'Dither', defaults.dither, 'Add low-level noise to reduce rounding distortion in 16-bit or 24-bit audio');
  const tailMode = select('tailMode', 'Tail', [option('leave', 'Leave remainder'), option('cut', 'Cut at end'), option('wrap', 'Wrap remainder')]);
  const tail = h('input', { type: 'number', name: 'tail', 'aria-label': 'Tail in seconds', min: 0, max: 20, step: 'any', value: '3' });
  const hint = h('span', { class: 'ex-tail-note' });
  const inserts = toggle('insertEffects', 'Insert effects', true, 'Apply the effects on each enabled mixer insert');
  const master = toggle('masterEffects', 'Master effects', true, 'Apply the effects in the master strip to the master file');
  const limiter = toggle('limiter', 'Safety limiter', true, 'Limit master sample peaks to −2 dB before encoding');
  const time = (name, label) => h('input', { name, type: 'text', spellcheck: false, 'aria-label': label + ' in bars and steps',
    'data-hint': 'Bar and step, both starting at 1 · Up/down moves by a step · Shift moves by a bar' });
  const start = time('start', 'Start'), end = time('end', 'End');
  const overview = exportOverview(store, setRange);
  const reset = h('button', { type: 'button', class: 'btn ex-reset', onClick: loadSource, 'data-hint': 'Restore source range' }, 'Reset');
  const summary = h('div', { class: 'ex-summary', role: 'status', 'aria-live': 'polite' });
  const warning = h('div', { class: 'ex-warning', role: 'alert' });
  const cancel = h('button', { class: 'btn', type: 'button', onClick: () => dialog.close(null) }, 'Cancel');
  const submit = h('button', { class: 'btn primary', type: 'submit' }, icon('export'), 'Export…');
  const form = h('form', { class: 'ex-form', noValidate: true },
    h('div', { class: 'ex-source' }, field('Source', source), field('Output', output)),
    overview.canvas,
    h('div', { class: 'ex-range' }, h('label', {}, 'From', start), h('label', {}, 'To', end),
      h('span', { 'data-hint': 'The end is the first position left out of the export' }, 'Bar:step'), reset),
    h('div', { class: 'ex-quality' }, field('Format', format), field('Sample rate', rate),
      field('Bit depth', depth), field('Bitrate', bitrate), dither.label),
    h('div', { class: 'ex-tail' }, field('Tail', tailMode), field('Seconds', tail), hint),
    h('div', { class: 'ex-options' }, inserts.label, master.label, limiter.label),
    warning,
    h('div', { class: 'modal-buttons' }, summary, cancel, submit));
  let pattern, length, original, selected;
  let lastFormat = format.value;
  let pcmRate = rate.value, wavDepth = depth.value;
  let integerDither = dither.control.checked;

  function loadSource() {
    pattern = store.pattern(Number(source.value));
    const span = pattern ? store.patternSteps(pattern) : songEnd;
    original = source.value === 'loop' ? loop : { start: 0, end: span };
    length = Math.max(span, original.end);
    setRange(original);
  }

  function setRange(range) {
    selected = range;
    start.value = formatPosition(range.start, store.barSteps);
    end.value = formatPosition(range.end, store.barSteps);
    refresh();
  }

  function position(el, key) {
    const text = el.value.trim();
    // Preserve imported timings at full precision when the user did not touch the boundary.
    const pos = text === formatPosition(selected[key], store.barSteps) ? selected[key] : readPosition(text, store.barSteps);
    el.setAttribute('aria-invalid', String(!Number.isFinite(pos)));
    if (!Number.isFinite(pos)) throw new Error(`Enter a bar or a bar and step, such as 2:1. This meter has ${store.barSteps} steps per bar.`);
    return pos;
  }

  function refresh() {
    const mp3 = format.value === 'mp3';
    // A brief switch to MP3 or FLAC should not silently lower a WAV's resolution.
    if (lastFormat !== format.value) {
      if (lastFormat !== 'mp3') pcmRate = rate.value;
      if (lastFormat === 'wav') wavDepth = depth.value;
      if (lastFormat === 'mp3' && !mp3) rate.value = pcmRate;
      if (format.value === 'wav') depth.value = wavDepth;
      lastFormat = format.value;
    }
    const flac = format.value === 'flac';
    for (const item of rate.options) item.disabled = mp3 && Number(item.value) > 48000;
    if (mp3 && Number(rate.value) > 48000) rate.value = '48000';
    depth.lastElementChild.disabled = flac;
    if (flac && depth.value === '32') depth.value = '24';
    depth.closest('label').hidden = mp3;
    bitrate.closest('label').hidden = !mp3;
    if (!dither.control.disabled) integerDither = dither.control.checked;
    dither.control.disabled = mp3 || depth.value === '32';
    dither.control.checked = !dither.control.disabled && integerDither;
    tail.disabled = tailMode.value === 'cut';
    hint.textContent = {
      cut: 'End exactly at the range boundary.',
      wrap: 'Mix the release into the start for a loop.',
      leave: 'Keep the release after the range ends.',
    }[tailMode.value];
    const split = output.value === 'stems';
    try {
      const range = { start: position(start, 'start'), end: position(end, 'end') };
      if (tail.value === '' && !tail.disabled) throw new Error('Enter a release length in seconds.');
      const opts = {
        scope: pattern ? 'pattern' : 'song', pattern: pattern?.id, range,
        format: format.value, sampleRate: Number(rate.value),
        ...(mp3 ? { bitrate: Number(bitrate.value) } : { bits: Number(depth.value), dither: !dither.control.disabled && dither.control.checked }),
        tailMode: tailMode.value, tail: Number(tail.value),
        insertEffects: inserts.control.checked, masterEffects: master.control.checked, limiter: limiter.control.checked,
      };
      const plan = exportPlan(store, opts);
      selected = range;
      reset.disabled = range.start === original.start && range.end === original.end;
      overview.show(pattern, Math.max(length, range.end), selected);
      const count = split ? tracks.length + 1 : 1;
      const bytes = count * (mp3 ? plan.seconds * plan.bitrate * 125 : 44 + plan.frames * plan.bits / 4);
      const size = bytes < 1e6 ? Math.ceil(bytes / 1e3) + ' kB' : (bytes / 1e6).toFixed(1) + ' MB';
      const estimate = flac ? 'lossless' : (mp3 ? '≈ ' : '') + size;
      const bars = plan.bars < 0.001 ? '< 0.001' : Number(plan.bars.toFixed(3));
      summary.replaceChildren(h('strong', {}, formatDuration(plan.seconds)), h('span', {}, `${bars} ${bars === 1 ? 'bar' : 'bars'} · ${count} ${split ? 'files' : 'file'} · ${estimate}`));
      warning.textContent = mp3 && (split || tailMode.value === 'wrap') ? 'For sample-aligned loops and stems, use WAV or FLAC.' : '';
      submit.disabled = false;
      return { ...opts, split };
    } catch (error) {
      warning.textContent = error.message;
      summary.replaceChildren();
      reset.disabled = false;
      submit.disabled = true;
      return null;
    }
  }
  for (const [el, key] of [[start, 'start'], [end, 'end']]) {
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const increment = (e.shiftKey ? store.barSteps : 1) * (e.key === 'ArrowUp' ? 1 : -1);
      const value = clamp(selected[key] + increment, 0, Math.max(selected.end, length));
      if (el === start ? value < selected.end : value > selected.start) setRange({ ...selected, [key]: value });
    });
  }
  form.addEventListener('input', (e) => {
    if (e.target === source) loadSource(); else refresh();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const opts = refresh();
    if (opts) dialog.close(opts);
  });
  loadSource();
  const dialog = pickerDialog('Export audio', form, 'export-dialog');
  source.focus();
  try { return await dialog.done; }
  finally { overview.dispose(); }
}
