import { h } from '../util.js';
import { detectTempo, tempoRegion, TempoTap } from '../audio/tempodetect.js';
import { sampleMonitor } from '../audio/sample-monitor.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';

const number = (value) => String(+value.toFixed(3));
const label = (text, input) => h('label', { class: 'pulse-field' }, text, input);
const option = (value, text) => h('option', { value }, text);

/** The clip editor stages the result. A direct Playlist action can also
 * change just the project tempo. No setting changes while tapping. */
export async function tempoDialog(app, draft = null, publish = false) {
  const { store, transport } = app;
  const previous = store.project.bpm;
  const session = store.session;
  const buffer = draft?.sample.buffer;
  let region;
  try {
    if (draft) region = tempoRegion(draft.raw, draft.map, buffer);
  } catch (error) { showToast(error.message); return; }
  const bar = store.barSteps;
  const tapper = new TempoTap();
  const abort = new AbortController();
  const monitor = draft && sampleMonitor(app.engine, updatePlay);
  const play = h('button', { class: 'btn pulse-play', onClick: listen, disabled: region && region.to - region.from < 0.01,
    'data-hint': 'Play the original recording forward at its recorded speed' });
  const tap = h('button', { class: 'pulse-tap' }, icon('metronome'), 'Tap', h('kbd', {}, 'Space'));
  const taps = h('span', { class: 'pulse-count', role: 'status' });
  const reset = h('button', { class: 'btn', onClick: () => { tapper.reset(); counts(); tap.focus(); } }, 'Reset taps');
  const result = h('div', { class: 'pulse-result' });
  const meter = h('div', { class: 'pulse-read', role: 'status' }, 'Measuring tempo…');
  const choices = h('div', { class: 'pulse-choices' });
  const tempo = h('input', { class: 'pulse-bpm', type: 'number', step: 'any', inputMode: 'decimal' });
  const bars = h('input', { class: 'pulse-bars', type: 'number', min: '0.001', step: 'any', inputMode: 'decimal' });
  const target = h('select', { class: 'pulse-target', onChange: refresh },
    option('stretch', 'Fit clip · keep pitch'), option('resample', 'Fit clip · change pitch'),
    publish && option('project', 'Set project tempo'));
  target.value = draft?.raw.stretch?.mode || 'stretch';
  const adjust = (text, fn) => h('button', { class: 'btn', onClick: () => set(fn(bpm)) }, text);
  const half = adjust('Half', (v) => v / 2), twice = adjust('Double', (v) => v * 2), round = adjust('Round', Math.round);
  const apply = h('button', { class: 'btn primary pulse-apply', onClick: () => close(true) });
  const cancel = h('button', { class: 'btn', onClick: () => close() }, 'Cancel');
  const fields = h('div', { class: 'pulse-fields' }, label(draft ? 'Tempo (BPM)' : 'Project BPM', tempo),
    draft && label('Clip length in bars', bars), h('div', { class: 'pulse-scale' }, half, twice, round));
  const { done, close } = pickerDialog(draft ? 'Detect tempo and fit clip' : 'Tap tempo', [
    draft && h('div', { class: 'pulse-source' }, play,
      h('div', {}, h('strong', { title: draft.sample.name }, draft.sample.name),
        h('span', {}, `${number(region.to - region.from)} s · Project ${previous} BPM`))),
    draft && h('div', { class: 'pulse-detect' }, meter, choices),
    h('div', { class: 'pulse-tapping' }, tap, taps, reset),
    fields,
    draft && label('Apply to', h('span', { class: 'select-field' }, target)),
    result, h('div', { class: 'pulse-actions' }, cancel, apply),
  ], 'pulse-dialog');
  let bpm, edited = false, flash;
  const project = () => !draft || target.value === 'project';
  const barSeconds = bar * 15;
  function refresh() {
    const base = project();
    const min = base ? 10 : 20, max = base ? 522 : 400;
    tempo.min = min;
    tempo.max = max;
    const valid = Number.isFinite(bpm) && bpm >= min && bpm <= max;
    for (const b of choices.children) b.setAttribute('aria-pressed', String(+b.dataset.bpm === bpm));
    half.disabled = !(bpm / 2 >= min);
    twice.disabled = !(bpm > 0 && bpm * 2 <= max);
    round.disabled = !(bpm > 0 && bpm !== Math.round(bpm));
    apply.textContent = base ? 'Set tempo' : publish ? 'Fit clip' : 'Use tempo';
    apply.disabled = !valid || (base && previous === +bpm.toFixed(3));
    result.textContent = !valid ? `Enter a tempo between ${min} and ${max} BPM.`
      : base ? `Base tempo  ${previous} → ${number(bpm)} BPM${transport.songTempo.varies ? '. Automation still applies.' : ''}`
        : `${number(region.seconds * bpm / 15)} steps at the project tempo. Keeps the current trim and fades.`;
  }
  function set(next, field, manual = true) {
    edited ||= manual;
    bpm = next;
    if (field !== tempo) tempo.value = Number.isFinite(bpm) ? number(bpm) : '';
    if (region && field !== bars) bars.value = Number.isFinite(bpm) ? number(region.seconds * bpm / barSeconds) : '';
    refresh();
  }
  tempo.addEventListener('input', () => set(tempo.valueAsNumber, tempo));
  bars.addEventListener('input', () => set(bars.valueAsNumber * barSeconds / region.seconds, bars));
  function counts() {
    taps.textContent = tapper.previous == null ? 'Tap each beat' : !tapper.bpm ? 'Tap again' : (tapper.intervals.length + 1) + ' taps';
  }
  function hit(e) {
    const rate = tapper.tap(e.timeStamp);
    counts();
    if (rate) set(rate);
    tap.classList.add('active');
    clearTimeout(flash);
    flash = setTimeout(() => tap.classList.remove('active'), 90);
  }
  tap.addEventListener('pointerdown', (e) => { if (!e.button) hit(e); });
  tap.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) hit(e);
  });
  tap.addEventListener('click', (e) => { if (!e.detail) hit(e); });
  function updatePlay() {
    play.replaceChildren(icon(monitor.playing ? 'stop' : 'play'), monitor.playing ? 'Stop' : 'Play source');
    play.setAttribute('aria-pressed', String(monitor.playing));
  }
  function listen() {
    if (monitor.playing) monitor.stop();
    else monitor.play(buffer, { start: region.from, limit: region.to - region.from });
    updatePlay();
    tap.focus();
  }
  async function scan() {
    try {
      const found = await detectTempo(buffer, { ...region, near: previous, signal: abort.signal });
      if (abort.signal.aborted) return;
      if (!found.bpm) { meter.textContent = 'No steady beat found. Tap along or enter the clip length in bars.'; return; }
      meter.textContent = 'Detected BPM' + (found.truncated ? ' · first 90 seconds' : '');
      choices.replaceChildren(...found.candidates.map(({ bpm }) =>
        h('button', { class: 'btn', dataset: { bpm }, onClick: () => set(bpm) }, number(bpm))));
      if (!edited) set(found.bpm, null, false);
      else refresh();
    } catch (err) { if (!abort.signal.aborted) meter.textContent = err.message; }
  }
  counts();
  set(draft ? draft.raw.stretch?.bpm ?? NaN : previous, null, false);
  tap.focus();
  if (draft) { updatePlay(); scan(); }
  const accepted = await done;
  abort.abort();
  clearTimeout(flash);
  monitor?.stop();
  if (!accepted || apply.disabled) return;
  try {
    if (session !== store.session || store.project.bpm !== previous) throw new Error('The project tempo changed. Reopen the tempo controls.');
    draft?.check();
    if (project()) {
      store.checkpoint();
      transport.setBpm(bpm);
    } else {
      draft.change('tempoFit', { mode: target.value, bpm });
      if (publish) draft.apply();
    }
    return true;
  } catch (err) { showToast(err.message); }
}
