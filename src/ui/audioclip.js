import { clamp, gainToDb, h, rgba } from '../util.js';
import { playlistDestinations } from './clipplacement.js';
import { tempoDialog } from './tempodialog.js';
import { openClipDraft } from '../clipdraft.js';
import { formatDuration, formatPosition, readPosition } from '../musicaltime.js';
import { audibleEnd, startAudioClip } from '../audio/cliptime.js';
import { FADE_KEYS } from '../audio/clipfades.js';
import { T } from '../theme.js';
import { clipColors } from './clipcolors.js';
import { drawEnvelope, envelopeView, fadeName, SHAPES } from './clipenvelope.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';
import { pickTrack } from './trackpicker.js';
import { trackLabel } from '../tracksearch.js';

const precise = (v) => +v.toFixed(6);
const field = (text, el) => h('label', { class: 'ex-field' }, text,
  el.tagName === 'SELECT' ? h('span', { class: 'select-field' }, el) : el);

function routeName(store, mixer) {
  return trackLabel(mixer, store.project.mixer[mixer]?.name ?? '');
}

function pickOutput(store, clips, choose) {
  const track = clips[0].track;
  const sameLane = clips.every((c) => c.track === track);
  const current = clips.every((c) => c.mixer === clips[0].mixer) ? clips[0].mixer ?? null : undefined;
  const detail = sameLane ? routeName(store, store.project.playlist.tracks[track].mixer) : 'Use each Playlist track’s output';
  const title = clips.length === 1 ? 'Audio clip output' : 'Output for ' + clips.length + ' audio clips';
  return pickTrack(store, title, { current, follow: { name: 'Follow track', short: 'PL', detail } }, choose);
}

export function routeAudioClips(store, clips) {
  return pickOutput(store, clips, (mixer) => {
    if (clips.every((c) => (c.mixer ?? null) === mixer)) return;
    store.transaction(() => {
      for (const c of clips) {
        if (mixer === null) delete c.mixer; else c.mixer = mixer;
      }
    });
    store.emit('playlist');
  });
}

export async function detectClipTempo(app, original) {
  try { return await tempoDialog(app, await openClipDraft(app, original), true); }
  catch (error) { showToast(error.message); }
}

export async function audioClipEditor(app, original) {
  const { store, engine } = app;
  let draft;
  try { draft = await openClipDraft(app, original); }
  catch (err) { showToast(err.message); return; }
  const { sample, map } = draft;
  const { buffer } = sample;
  const bar = store.barSteps;
  const controls = {}, errors = new Map();
  const duration = h('span', { class: 'ac-duration' });
  const help = h('span', { class: 'ac-status', role: 'status' });
  const inputs = (name, control) => {
    controls[name] = control;
    return control;
  };
  const number = (name, label, min, max, step = 0.1) => field(label, inputs(name,
    h('input', { name, type: 'number', min, max, step })));
  const select = (name, label, options) => field(label, inputs(name, h('select', { name },
    options.map(([value, text]) => h('option', { value }, text)))));
  const toggle = (name, text) => h('label', { class: 'ex-switch' }, inputs(name, h('input', { name, type: 'checkbox' })), text);
  const button = (label, action, glyph, hint) => h('button', { class: 'btn', onClick: action, 'data-hint': hint },
    glyph && icon(glyph), label);

  const wave = h('canvas', { class: 'ac-wave', role: 'img', 'aria-label': 'Adjusted clip waveform',
    'data-hint': 'Click to audition from here · Space to play from the start' });
  const pointer = h('div', { class: 'ac-needle', hidden: true });
  const play = button('Play clip', () => voice ? stop() : audition(), 'play', 'Audition this clip · Space');
  play.classList.add('ac-play');
  const reset = button('Reset', () => {
    stop(); errors.clear(); draft.reset(); refresh();
  }, 'undo', 'Undo all changes in this window');
  const fit = button('Fit tempo…', async () => {
    stop();
    if (await tempoDialog(app, draft)) {
      errors.delete('bpm');
      errors.delete('mode');
      refresh();
    }
  }, 'metronome', 'Detect the source tempo, tap it or fit the trimmed clip to an exact number of bars');
  fit.classList.add('ac-fit-tempo');
  const full = button('Whole recording', () => change('fit'), 'fit', 'Remove both source trims and fit the whole recording');
  const cancel = button('Cancel', () => dialog.close());
  const apply = button('Apply', save);
  apply.classList.add('primary');
  const outputName = h('span');
  const output = h('button', { class: 'btn ac-output', 'aria-haspopup': 'dialog',
    onClick: () => pickOutput(store, [draft.clip], (v) => change('mixer', v)),
  }, outputName, icon('chevronDown'));
  const reverse = toggle('reverse', 'Reverse');
  const manual = toggle('manualFades', 'Manual fades only');
  manual.hidden = !store.project.playlist.autoCrossfades && !original.manualFades;
  const times = {};
  const content = h('div', { class: 'ac-body ex-form' },
    h('div', { class: 'ac-view' }, wave, pointer),
    h('div', { class: 'ac-tools' }, play, duration, h('span', { class: 'se-flex' }), reverse, fit, full),
    h('div', { class: 'ac-timing' },
      field('Start (bar:step)', inputs('start', h('input', { type: 'text', name: 'start' }))),
      select('track', 'Track', playlistDestinations(store)),
      number('offset', 'Offset (steps)', 0, null, 0.25),
      number('len', 'Length (steps)', 0.000001, null, 0.25),
      number('gain', 'Gain (dB)', -96, 36), number('pan', 'Pan (%)', -100, 100, 1), number('pitch', 'Pitch (st)', -24, 24)),
    h('div', { class: 'ac-mode' },
      select('mode', 'Playback', [['', 'As recorded'], ['stretch', 'Stretch · keep pitch'], ['resample', 'Resample · pitch follows']]),
      number('bpm', 'Source BPM', 20, 400, 0.01), h('span', { class: 'ac-mode-hint' }), field('Mixer output', output)),
    h('div', { class: 'ac-fades' }, FADE_KEYS.map((key) => {
      times[key] = h('span', { class: 'ac-fade-time' });
      return h('div', { class: 'ac-fade' }, h('div', { class: 'ac-fade-head' }, fadeName(key), times[key]),
        h('div', { class: 'ac-fields' },
          number(key, 'Steps', 0, null, 0.25), select(key + 'Curve', 'Shape', SHAPES), number(key + 'Tension', 'Bend (%)', -100, 100, 1)));
    })),
    manual,
    h('div', { class: 'modal-buttons ac-actions' }, reset, help, cancel, apply));
  const title = h('div', { class: 'se-heading' }, icon('wave'), 'Audio clip',
    h('span', { class: 'se-name', title: sample.name }, sample.name),
    h('span', {}, buffer.sampleRate / 1000 + ' kHz'));
  const dialog = pickerDialog(title, content, 'sample-dialog ac-dialog');
  const context = wave.getContext('2d');
  let voice, frame, view;
  function paint() {
    const clip = draft.clip;
    const w = wave.clientWidth, height = wave.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!w || !height) return;
    wave.width = Math.round(w * dpr);
    wave.height = Math.round(height * dpr);
    context.scale(dpr, dpr);
    const colors = clipColors(T.gridA, '#4f8a9c', false);
    context.fillStyle = colors.body;
    context.fillRect(0, 0, w, height);
    const px = w / clip.len;
    const unit = bar * 2 ** Math.max(0, Math.ceil(Math.log2(20 / (px * bar))));
    context.fillStyle = rgba(colors.note, 0.23);
    for (let at = Math.ceil(clip.start / unit) * unit; at < clip.start + clip.len; at += unit) {
      context.fillRect(Math.round((at - clip.start) * px), 0, 1, height);
    }
    context.fillRect(0, Math.floor(height / 2), w, 1);
    view = envelopeView(clip, buffer, 15 / store.project.bpm, map.varies ? map : null, 0, w, height, w);
    drawEnvelope(context, view, 0, colors);
  }
  function value(name, v, except) {
    const control = controls[name];
    if (except !== name && !errors.has(name)) {
      if (control.type === 'checkbox') control.checked = !!v;
      else control.value = v;
    }
    control.setAttribute('aria-invalid', String(errors.has(name)));
  }
  function refresh(except) {
    const c = draft.clip;
    paint();
    value('start', formatPosition(c.start, bar), except);
    value('len', precise(c.len), except);
    value('track', c.track);
    value('offset', precise(c.offset || 0), except);
    const lane = store.project.playlist.tracks[c.track];
    const name = routeName(store, c.mixer ?? lane.mixer);
    outputName.textContent = c.mixer == null ? 'Track → ' + name : name;
    output.dataset.hint = c.mixer == null ? 'Following ' + lane.name + ' → ' + name : 'Pinned to ' + name + ' · choose Follow track to reset';
    output.setAttribute('aria-label', 'Mixer output · ' + output.dataset.hint);
    value('pan', precise((c.pan || 0) * 100), except);
    value('pitch', c.pitch ?? 0, except);
    value('gain', +Math.max(-96, gainToDb(c.gain ?? 1)).toFixed(2), except);
    value('reverse', c.reverse);
    value('manualFades', c.manualFades);
    value('mode', c.stretch?.mode || '');
    value('bpm', precise(draft.bpm), except);
    controls.bpm.disabled = !c.stretch;
    content.querySelector('.ac-mode-hint').textContent = c.stretch
      ? 'Follows project tempo. Changing source BPM keeps your trim.'
      : 'Plays at its recorded speed through tempo changes.';
    for (const key of FADE_KEYS) {
      const auto = c[key] && !draft.raw[key];
      controls[key].disabled = !!auto;
      controls[key].max = c.len;
      controls[key + 'Curve'].disabled = controls[key + 'Tension'].disabled = !c[key] || !!auto;
      value(key, precise(c[key] ?? 0), except);
      value(key + 'Curve', c[key + 'Curve'] || 'linear');
      value(key + 'Tension', precise((c[key + 'Tension'] || 0) * 100), except);
      times[key].textContent = (auto ? 'Automatic · ' : '') + +(view.fades[key] * 1000).toFixed(2) + ' ms';
    }
    const end = audibleEnd(c, buffer.duration, 0, map);
    const seconds = map.timeAt(end) - map.timeAt(c.start);
    duration.textContent = formatDuration(seconds) + ' · ends at ' + formatPosition(end, bar);
    const problem = errors.values().next().value || (seconds <= 0 ? 'The offset is past the end of the recording.' : '');
    play.disabled = apply.disabled = !!problem;
    help.textContent = problem || (end + 1e-6 < c.start + c.len ? 'The recording ends before the clip.' : '');
    help.classList.toggle('error', !!problem);
  }
  function change(key, v) {
    stop();
    try {
      if (key === 'start' && !Number.isFinite(v)) throw new Error('Enter a bar and step, such as 2:1.');
      draft.change(key, v);
      errors.delete(key);
      if (key === 'fit') { errors.delete('len'); errors.delete('offset'); }
      if (!draft.raw.stretch) errors.delete('bpm');
      for (const k of FADE_KEYS) {
        if (!draft.raw[k]) errors.delete(k + 'Tension');
        if (draft.clip[k] && !draft.raw[k]) errors.delete(k);
      }
    } catch (err) { errors.set(key, err.message); }
    refresh(key);
  }
  function stop() {
    cancelAnimationFrame(frame);
    if (voice) engine.stopPreview(voice);
    voice = null;
    pointer.hidden = true;
    play.replaceChildren(icon('play'), 'Play clip');
  }
  function audition(fraction = 0) {
    if (play.disabled) return;
    stop();
    try {
      draft.check();
      engine.ensure();
      const c = draft.clip;
      const from = c.start + fraction * c.len;
      const origin = map.timeAt(from);
      voice = startAudioClip(engine, c, sample, 'preview', engine.ctx.currentTime, from, map.stepDur(from), map.varies ? map : null);
      if (!voice) return;
      pointer.hidden = false;
      play.replaceChildren(icon('stop'), 'Stop');
      function tick() {
        if (!voice || !engine.voices.has(voice) || engine.ctx.currentTime >= voice.end) { stop(); return; }
        const step = map.stepAt(origin + Math.max(0, engine.ctx.currentTime - voice.t0));
        pointer.style.left = (clamp((step - c.start) / c.len, 0, 1) * 100) + '%';
        frame = requestAnimationFrame(tick);
      }
      tick();
    } catch (err) { stop(); help.classList.add('error'); help.textContent = err.message; }
  }
  function save() {
    if (apply.disabled) return;
    try { draft.apply(); dialog.close(); }
    catch (err) { help.classList.add('error'); help.textContent = err.message; }
  }
  content.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.name) return;
    const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? el.valueAsNumber
      : el.name === 'start' ? readPosition(el.value, bar) : el.name === 'track' ? Number(el.value) : el.value;
    change(el.name, val);
  });
  content.addEventListener('keydown', (e) => {
    if (e.target.closest('button,select,[type=checkbox]')) return;
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) play.click(); }
  });
  wave.addEventListener('click', (e) => audition(clamp(e.offsetX / wave.clientWidth, 0, 1)));
  const observer = new ResizeObserver(paint);
  observer.observe(wave);
  refresh();
  controls.start.select();
  await dialog.done;
  observer.disconnect();
  stop();
}
