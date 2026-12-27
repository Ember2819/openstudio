import { takePreview } from '../audio/takepreview.js';
import { clipBounds } from '../clipedit.js';
import { formatDuration, formatPosition, readPosition } from '../musicaltime.js';
import { watchProject } from '../projectio.js';
import { editTakes, stackable, takeEnd } from '../takeedit.js';
import { takeStack } from '../takegroups.js';
import { TempoMap } from '../tempo.js';
import { clamp, h } from '../util.js';
import { pickerDialog } from './dialog.js';
import { icon } from './icons.js';
import { takeWaves } from './takewaves.js';
import { showToast } from './toast.js';

const blocked = (app) => app.recorder?.capturing || app.transport.pending || (app.transport.playing && app.transport.recording);
const msg = 'Finish recording before editing takes.';

export function takeCommands(app, clip, selection, picked) {
  const { store } = app;
  const edit = (action, clips = [clip], range) => {
    if (blocked(app)) return showToast(msg);
    try {
      const { changed } = editTakes(store, action, clips, range);
      picked(changed.find((c) => !c.mute) ?? clip);
    } catch (err) { showToast(err.message); }
  };
  if (!clip.takeGroup) {
    if (!stackable(selection)) return [];
    return [{ label: 'Stack as takes · play this clip', action: () => edit('stack', [clip, ...selection.filter((c) => c !== clip)]) }];
  }
  return [
    { label: 'Compare takes…', shortcut: 'Shift+T', action: () => compareTakes(app, clip, picked) },
    { label: 'Use pass ' + clip.takePass, submenu: [
      { label: 'Whole pass', action: () => edit('choose') },
      { label: 'Playlist range only', disabled: !store.project.loop, action: () => edit('choose', [clip], store.project.loop) },
      { separator: true },
      { label: 'Unstack and keep current mutes', action: () => edit('unstack') },
    ] },
    { separator: true },
  ];
}

export async function compareTakes(app, clip, picked) {
  if (blocked(app)) return showToast(msg);
  const { store, engine, transport } = app;
  const passes = takeStack(store, clip);
  if (passes.length < 2) return showToast('Choose a clip from a take stack.');
  const current = watchProject(store);
  const project = store.project;
  const all = passes.flatMap((p) => p.clips);
  const live = all.filter((c) => !c.mute);
  const bounds = clipBounds(all);
  const bar = store.barSteps;
  const map = new TempoMap(store, 'song');
  const last = all.find((c) => c.start + c.len === bounds.end);
  const position = (step) => formatPosition(step, bar);
  const length = (r) => map.timeAt(r.end) - map.timeAt(r.start);
  const field = (name) => h('input', { type: 'text', name, autocomplete: 'off', spellcheck: false,
    'aria-label': name + ' in bars and steps', onFocus: (e) => e.target.select() });
  const button = (cls, name, click, glyph) => h('button', { class: 'btn tk-' + cls, onClick: click },
    glyph && icon(glyph), h('span', {}, name));
  let index = passes.findIndex((p) => p.number === clip.takePass);
  let range = null, loop = false, compare = false, frame, updated, ready = false;
  const hint = h('div', { class: 'tk-message', role: 'status' });
  const start = field('Start'), end = field('End');
  const playlistRange = project.loop;
  const play = button('play', 'Play', toggle, 'play');
  const repeat = button('loop', 'Loop', () => {
    loop = !loop;
    sync();
    if (audio.playing) listen(true);
  }, 'loop');
  const original = button('current', 'Hear current edit', () => {
    compare = !compare;
    listen(true);
  }, 'speaker');
  const whole = button('whole', 'Whole', () => setRange(null));
  const useRange = button('playlist', 'Playlist range', () => setRange(playlistRange));
  const duration = h('span', { class: 'tk-duration' });
  const apply = button('apply', 'Use pass', save);
  const waves = takeWaves(app, passes, bounds, map, select, setRange);
  const audio = takePreview(app, map, playback);
  const title = h('div', { class: 'tk-head' }, icon('wave'), h('strong', {}, 'Compare takes'),
    h('span', {}, passes.length + ' passes'), h('span', {}, 'Solo audition through Master'));
  const controls = h('div', { class: 'tk-controls' }, play, repeat, original, duration);
  const rangeFields = h('div', { class: 'tk-bounds' }, whole, useRange,
    h('label', {}, 'Start', start), h('label', {}, 'End', end));
  const foot = h('div', { class: 'tk-foot' }, hint, button('cancel', 'Cancel', () => close()), apply);
  const body = h('div', { class: 'tk-body' }, title, controls, waves.list, rangeFields, foot);
  const { close, done } = pickerDialog('Compare takes', body, 'tk-editor');

  function message(value = '') {
    hint.classList.toggle('error', !!value);
    hint.textContent = value || 'Drag a waveform to select a phrase. Use ↑ and ↓ to switch passes.';
  }

  function valid() {
    if (blocked(app)) return msg;
    if (project !== store.project || !current()) return 'The project changed. Reopen the takes.';
    if (!ready) return 'Loading recordings…';
    return '';
  }

  function playback(error) {
    cancelAnimationFrame(frame);
    play.replaceChildren(icon(audio.playing ? 'stop' : 'play'), h('span', {}, audio.playing ? 'Stop' : 'Play'));
    original.setAttribute('aria-pressed', String(audio.playing && compare));
    if (error) message(error);
    function draw() {
      waves.position(audio.position());
      if (audio.playing) frame = requestAnimationFrame(draw);
    }
    draw();
  }

  function listen(keepPosition = false) {
    const problem = valid();
    if (problem) return message(problem);
    if (transport.playing) transport.pause();
    message();
    try { audio.play(compare ? live : passes[index].clips, range ?? bounds, loop, keepPosition); }
    catch (err) { message(err.message); }
  }
  function toggle() {
    if (audio.playing) return audio.stop();
    compare = false;
    listen();
  }
  function select(next) {
    index = clamp(next, 0, passes.length - 1);
    compare = false;
    waves.pick(index);
    if (!start.hasAttribute('aria-invalid')) message();
    sync();
    if (audio.playing) {
      if (play.disabled) audio.stop();
      else listen(true);
    }
  }
  function setRange(r) {
    const a = r?.start, b = r?.end;
    if (r && !(a >= bounds.start - 1e-6 && b <= takeEnd(store, map, last, bounds.end) + 1e-6 && Math.min(b, bounds.end) > a + 1e-6)) {
      start.setAttribute('aria-invalid', 'true');
      end.setAttribute('aria-invalid', 'true');
      play.disabled = original.disabled = apply.disabled = true;
      audio.stop();
      return message('Use bar and step positions between ' + position(bounds.start) + ' and ' + position(bounds.end) + '.');
    }
    start.removeAttribute('aria-invalid');
    end.removeAttribute('aria-invalid');
    range = r && { start: Math.max(bounds.start, a), end: Math.min(bounds.end, b) };
    start.value = position(range?.start ?? bounds.start);
    end.value = position(range?.end ?? bounds.end);
    waves.range(range);
    message();
    sync();
    if (audio.playing) {
      if (compare ? original.disabled : play.disabled) audio.stop();
      else listen();
    }
  }
  function sync() {
    const seconds = length(range ?? bounds);
    if (seconds < 0.05) loop = false;
    repeat.disabled = seconds < 0.05;
    repeat.setAttribute('aria-pressed', String(loop));
    whole.setAttribute('aria-pressed', String(!range));
    useRange.disabled = !playlistRange;
    useRange.setAttribute('aria-pressed', String(!!range && playlistRange?.start === range.start && playlistRange.end === range.end));
    duration.textContent = formatDuration(seconds);
    const invalid = !ready || start.hasAttribute('aria-invalid');
    const missing = (c) => (!range || (c.start < range.end && c.start + c.len > range.start)) && !store.samples.get(c.sampleId)?.buffer;
    const unavailable = ready && passes[index].clips.some(missing);
    play.disabled = apply.disabled = invalid || unavailable;
    original.disabled = invalid || !live.length || live.some(missing);
    if (unavailable && !invalid) message('This recording is unavailable. Choose a different pass.');
    apply.lastChild.textContent = range ? 'Use phrase' : 'Use pass ' + passes[index].number;
  }
  function save() {
    if (apply.disabled) return;
    const problem = valid();
    if (problem) return message(problem);
    try {
      const pass = passes[index];
      const { changed } = editTakes(store, 'choose', [pass.clips[0]], range);
      updated = changed.find((c) => !c.mute) ?? pass.clips[0];
      close();
    } catch (err) { message(err.message); }
  }

  function read() { setRange({ start: readPosition(start.value, bar), end: readPosition(end.value, bar) }); }
  for (const field of [start, end]) {
    field.addEventListener('change', read);
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); read(); if (!apply.disabled) waves.list.focus(); }
    });
  }
  body.addEventListener('keydown', (e) => {
    if (e.target.closest('input') || e.isComposing) return;
    const jump = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: passes.length - 1 };
    if (Object.hasOwn(jump, e.key)) {
      waves.list.focus({ preventScroll: true });
      select(jump[e.key]);
    } else if (e.target.closest('button')) return;
    else if (e.key === ' ') { if (!e.repeat && !play.disabled) toggle(); }
    else if (e.key === 'Enter') { if (!e.repeat) save(); }
    else return;
    e.preventDefault();
  });

  const off = store.on('project', () => { if (store.project !== project) close(); });
  setRange(null);
  waves.list.focus();
  select(index);
  message('Loading recordings…');
  const samples = [...new Set(all.map((c) => c.sampleId))];
  Promise.all(samples.map((id) => engine.ensureSample(id))).then((buffers) => {
    if (!body.isConnected) return;
    ready = true;
    waves.redraw();
    message(buffers.some((buffer) => !buffer) ? 'One or more recordings are unavailable.' : '');
    sync();
  }, (err) => message(err.message));
  await done;
  off();
  audio.stop();
  waves.dispose();
  if (updated) picked(updated);
}
