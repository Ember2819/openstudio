import { MIXER_TRACKS } from '../limits.js';
import { h } from '../util.js';
import { projectRevision } from '../agent/revision.js';
import { guardRecording } from '../agent/helpers.js';
import { prepareMix } from '../agent/automix.js';
import { STYLE_IDS, STYLES } from '../agent/music/styles.js';
import { playComparison, renderComparison } from '../audio/mixpreview.js';
import { formatPosition } from '../musicaltime.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';
import { mixReview } from './mixreview.js';
import { showToast } from './toast.js';

function select(key, name, value, items) {
  const field = h('select', { name: key }, items.map(([value, label, disabled]) => h('option', { value, disabled }, label)));
  field.value = value;
  return { field, row: h('label', { class: 'form-row' }, h('span', {}, name), h('span', { class: 'select-field' }, field)) };
}

export async function autoMixDialog(app) {
  const { store, engine, transport } = app;
  const p = store.project;
  const loop = p.loop;
  const hasSong = store.playlistEndStep() > 0;
  const useLoop = hasSong && loop && loop.end > loop.start && loop.start < store.playlistEndStep();
  const pos = (x) => formatPosition(x, store.barSteps);
  const initial = transport.effectiveMode === 'pattern' ? 'pattern' : useLoop && transport.loopEnabled ? 'loop' : 'song';
  const scope = select('scope', 'Source', initial, [
    ['song', 'Song · busiest four bars', !hasSong],
    ['loop', useLoop ? 'Playlist loop · ' + pos(loop.start) + ' – ' + pos(loop.end) : 'Playlist loop', !useLoop],
    ['pattern', 'Pattern · ' + store.currentPattern.name],
  ]);
  const mode = select('mode', 'Adjust', 'levels', [['levels', 'Levels only'], ['all', 'Levels, pan, routing and effects']]);
  const style = select('style', 'FX style', STYLE_IDS.includes(p.song?.style) ? p.song.style : 'pop', STYLE_IDS.map((id) => [id, STYLES[id].name]));
  const strength = h('input', { name: 'strength', type: 'range', min: 10, max: 100, step: 5, value: 70, 'aria-label': 'Level adjustment strength' });
  const amount = h('output');
  const description = h('div', { class: 'am-note' });
  const form = h('div', { class: 'am-settings' }, scope.row, mode.row, style.row,
    h('label', { class: 'form-row' }, h('span', {}, 'Strength'), h('span', { class: 'am-amount' }, strength, amount)), description);
  const status = h('div', { role: 'status', class: 'am-status' });
  const progress = h('progress', { max: 1, 'aria-label': 'Mix progress', hidden: true });
  const error = h('div', { role: 'alert', class: 'am-error' });
  const review = h('div', { class: 'am-review', hidden: true });
  const primary = h('button', { type: 'button', class: 'btn primary', onClick: () => draft ? apply() : calculate() }, 'Measure');
  const cancel = h('button', { class: 'btn am-cancel', onClick: () => dialog.close(null) }, 'Cancel');
  const back = h('button', { class: 'btn am-back', hidden: true, onClick: reset }, 'Settings');
  const preview = h('button', { class: 'btn am-listen', 'data-hint': 'Pause playback and loop the first 30 seconds of the measured passage', onClick: listen });
  const toggle = (choice, label) => h('button', { class: 'btn', onClick: () => switchTo(choice) }, label);
  const original = toggle(0, 'A  Original'), mix = toggle(1, 'B  Mix');
  const match = h('input', { type: 'checkbox', name: 'match', checked: true, onChange: () => switchTo(choice) });
  const compare = h('div', { class: 'am-compare', hidden: true }, preview,
    h('div', { class: 'am-switch', role: 'group', 'aria-label': 'Listen to' }, original, mix),
    h('label', { 'data-hint': 'Lower the louder preview to match the quieter one. Does not change the project.' }, match, 'Match RMS'));
  const root = h('div', { class: 'am-body' }, form, review, compare, progress, error,
    h('div', { class: 'modal-buttons' }, status, back, cancel, primary));
  const dialog = pickerDialog('Auto Mix', root, 'am-dialog');
  const box = root.closest('.modal');
  let draft, job, audio, player, choice = 1;
  const off = [
    store.on('project', () => dialog.close(null)),
    transport.on('change', () => { if (transport.playing && (player || job && draft)) stop(); }),
  ];

  function refresh() {
    const all = mode.field.value === 'all';
    style.row.hidden = !all;
    amount.textContent = strength.value + '%';
    strength.setAttribute('aria-valuetext', amount.textContent);
    description.textContent = all
      ? 'Build a starting mix with dedicated inserts, shared reverb and delay, and a master chain. Review every change before applying.'
      : 'Balance the current mix. Linked faders, shared buses, pan, routing and effects stay in place.';
  }

  function switchTo(index) {
    choice = index;
    original.setAttribute('aria-pressed', String(choice === 0));
    mix.setAttribute('aria-pressed', String(choice === 1));
    player?.select(choice, match.checked);
  }

  function label() {
    const active = player || (job && draft);
    preview.replaceChildren(icon(active ? 'stop' : 'play'), active ? 'Stop' : 'Listen');
    preview.setAttribute('aria-pressed', String(!!player));
  }

  function update(fraction, message) {
    progress.value = fraction;
    status.textContent = message;
  }

  function stop() {
    job?.abort();
    job = null;
    player?.stop();
    player = null;
    progress.hidden = true;
    label();
    if (draft) {
      const n = draft.report.stems.length;
      status.textContent = n + (n === 1 ? ' source' : ' sources') + ' · before safety limiter';
    }
  }

  function reset() {
    stop();
    draft = audio = null;
    error.textContent = status.textContent = '';
    back.hidden = compare.hidden = review.hidden = true;
    review.replaceChildren();
    form.hidden = primary.disabled = false;
    primary.textContent = 'Measure';
    box.classList.remove('reviewing');
    scope.field.focus();
  }

  async function calculate() {
    if (job) return;
    const ctl = job = new AbortController();
    const settings = {
      scope: scope.field.value === 'pattern' ? 'pattern' : 'song',
      ...(scope.field.value === 'loop' ? { range: { start: loop.start, end: loop.end } } : {}),
      plan: mode.field.value === 'all', style: style.field.value,
      strength: +strength.value / 100, maxSources: MIXER_TRACKS - 1, expectedRevision: projectRevision(store),
    };
    error.textContent = '';
    form.hidden = primary.disabled = true;
    progress.hidden = back.hidden = false;
    update(0, 'Preparing mix');
    back.focus();
    try {
      guardRecording(app);
      const result = await prepareMix(settings, { ...app, signal: ctl.signal }, undefined, update);
      if (ctl.signal.aborted) return;
      if (!result.report.calibrated) throw new Error(result.report.note || 'Choose a passage with sound.');
      review.replaceChildren(...mixReview(result, store.barSteps));
      draft = result;
      // The draft keeps its measurement signal to guard later commit.
      // Release the finished job without aborting that signal.
      job = null;
      stop();
      box.classList.add('reviewing');
      review.hidden = compare.hidden = false;
      primary.textContent = 'Apply mix';
      primary.disabled = !result.report.changed;
      switchTo(1);
      preview.focus();
    } catch (err) {
      if (ctl.signal.aborted) return;
      reset();
      error.textContent = err.message;
    }
  }

  async function listen() {
    if (player || job) return stop();
    const ctl = job = new AbortController();
    error.textContent = '';
    try {
      guardRecording(app);
      draft.verify();
      engine.ensure();
      if (!audio) {
        progress.hidden = false;
        label();
        const pair = await renderComparison(app, draft, ctl.signal, (v) => update(v, 'Rendering preview'));
        if (ctl.signal.aborted) return;
        audio = pair;
      }
      guardRecording(app);
      transport.pause();
      job = null;
      progress.hidden = true;
      player = playComparison(engine, audio, choice, match.checked);
      status.textContent = (audio.shortened ? 'First ' : 'Looping ') + audio.seconds.toFixed(1) + ' s';
      label();
    } catch (err) {
      if (ctl.signal.aborted) return;
      stop();
      error.textContent = err.message;
    }
  }

  function apply() {
    stop();
    try {
      draft.commit();
      dialog.close(draft.report);
      showToast('Mix applied. Undo restores the previous mix.');
    } catch (err) {
      primary.disabled = true;
      error.textContent = err.message;
    }
  }

  form.addEventListener('change', refresh);
  strength.addEventListener('input', refresh);
  root.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || !draft) return;
    if (e.key.toLowerCase() === 'a') switchTo(0);
    else if (e.key.toLowerCase() === 'b') switchTo(1);
    else if (e.key === ' ' && !e.target.closest('button, input, summary')) listen();
    else return;
    e.preventDefault();
  });
  refresh();
  scope.field.focus();
  try { return await dialog.done; }
  finally { for (const dispose of off) dispose(); stop(); }
}
