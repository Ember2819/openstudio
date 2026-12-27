import { clamp, h } from '../util.js';
import { sampleMonitor } from '../audio/sample-monitor.js';
import { formatDuration } from '../musicaltime.js';
import { icon } from './icons.js';
import { showMenu, showMenuBelow } from './menu.js';
import { browserWave } from './browserwave.js';

const sample = (node) => node.dragFile != null || node.dragSample != null;
const button = (graphic, label, onClick) => h('button', {
  class: 'br-control', 'data-hint': label, onClick,
}, icon(graphic));

/** The Browser owns one audition. Late decodes and completion events from
 * a previous sound can never take over the new selection or restart it. */
export function browserPlayer(app, files, tree, mark) {
  const { actions, engine, store } = app;
  const key = 'openstudio.browser.player';
  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(key)) ?? {}; } catch { /* default settings */ }
  let auto = prefs.auto === true, full = prefs.full === true, loop = false;
  let selection, request, frame, timer, instrument, short;
  const monitor = sampleMonitor(engine, finished);
  const gain = () => volume.valueAsNumber <= -60 ? 0 : 10 ** (volume.valueAsNumber / 20);
  const play = button('play', 'Play full sample', () => start(short ? monitor.position() : 0));
  const halt = button('stop', 'Stop preview', () => stop());
  const repeat = button('loop', 'Loop sample', () => {
    loop = !loop;
    repeat.setAttribute('aria-pressed', String(loop));
    if (monitor.playing) start(monitor.position());
  });
  repeat.setAttribute('aria-pressed', 'false');
  const volume = h('input', {
    type: 'range', min: -60, max: 0, step: 1, class: 'br-volume', 'aria-label': 'Sample preview volume',
    value: Number.isFinite(prefs.db) ? clamp(prefs.db, -60, 0) : -6,
    onInput: adjust, onChange: save, onDblclick: () => { volume.value = -6; adjust(); save(); },
  });
  const name = h('span', { class: 'br-filename' });
  const meta = h('span', { class: 'br-format' });
  const elapsed = h('span', { class: 'br-time' });
  const message = h('div', { class: 'br-message', role: 'status' });
  const add = button('plus', 'Open in new sampler', () => addChannel(selection.node));
  const edit = button('pencil', 'Edit a copy', () => editCopy(selection.node));
  const close = button('close', 'Close sample preview', () => { clear(); tree.focus(); });
  const wave = browserWave(start, () => monitor.playing ? stop() : start(), stop);
  const controls = h('div', { class: 'br-transport' }, play, halt, repeat, icon('speaker'), volume);
  const details = h('div', { class: 'br-properties' }, meta, elapsed);
  const el = h('section', { class: 'br-player', hidden: true, 'aria-label': 'Sample preview' },
    h('div', { class: 'br-current' }, name, edit, add, close), message, wave.el, details, controls);
  const options = button('more', 'Preview options', () => showMenuBelow(options, [
    { label: 'Full sample preview', checked: full, hint: 'Play past five seconds on a single click · Alt-click for one file',
      action: () => { full = !full; save(); } },
    { label: 'Preview samples with arrow keys', checked: auto, action: () => { auto = !auto; save(); } },
  ]));
  options.setAttribute('aria-haspopup', 'menu');
  adjust();

  function save() {
    try { localStorage.setItem(key, JSON.stringify({ auto, full, db: volume.valueAsNumber })); } catch { /* session only */ }
  }
  function adjust() {
    const value = gain() ? volume.value + ' dB' : 'Muted';
    volume.style.setProperty('--level', (volume.valueAsNumber + 60) / 60 * 100 + '%');
    volume.setAttribute('aria-valuetext', value);
    volume.dataset.hint = 'Sample preview volume · ' + value + ' · Double-click to reset';
    monitor.level(gain());
  }

  function finished() {
    cancelAnimationFrame(frame);
    short = false;
    play.classList.remove('active');
    mark(null);
    if (selection?.buffer) position(0);
  }
  function stop() {
    clearTimeout(timer);
    wave.cancel();
    if (instrument) engine.stopPreview(instrument);
    instrument = request = null;
    monitor.stop();
    finished();
    if (selection && !selection.buffer && !selection.error) el.hidden = true;
  }
  function clear() {
    stop();
    selection = null;
    wave.set(null);
    el.hidden = true;
  }
  function position(seconds) {
    wave.position(seconds);
    elapsed.textContent = formatDuration(seconds) + ' / ' + formatDuration(selection.buffer.duration);
  }
  function tick() {
    if (!monitor.playing) return;
    position(monitor.position());
    frame = requestAnimationFrame(tick);
  }
  function start(offset = 0, quick = false) {
    const buffer = selection?.buffer;
    if (!buffer) return;
    cancelAnimationFrame(frame);
    const start = clamp(offset, 0, Math.max(0, buffer.duration - 0.01));
    short = quick && !loop && buffer.duration - start > 5;
    monitor.play(buffer, { start, loop, gain: gain(), limit: short ? 5 : Infinity });
    mark(selection.path);
    play.classList.add('active');
    tick();
  }

  function display(text) {
    el.hidden = false;
    message.hidden = !text;
    message.textContent = text;
    edit.disabled = add.disabled = !!text;
    for (const child of [controls, wave.el, details]) child.hidden = !!text;
  }
  async function open(node, path, quick) {
    clear();
    const pending = request = {};
    selection = { node, path };
    name.textContent = node.label;
    name.title = node.title || node.label;
    display('Loading preview…');
    try {
      engine.ensure();
      const buffer = node.dragFile != null ? await files.library.decoded.read(node.dragFile)
        : await engine.ensureSample(node.dragSample);
      if (pending !== request) return;
      if (!buffer) throw new Error('This sample could not be decoded.');
      selection.buffer = buffer;
      const channels = buffer.numberOfChannels === 1 ? 'Mono' : buffer.numberOfChannels === 2 ? 'Stereo' : buffer.numberOfChannels + ' ch';
      meta.textContent = channels + ' · ' + buffer.sampleRate / 1000 + ' kHz';
      display('');
      wave.set(buffer);
      start(0, quick);
    } catch (err) {
      if (pending !== request) return;
      selection.error = true;
      display(err.message || 'Cannot preview this sample.');
    }
  }

  const source = (node) => node.dragFile != null ? files.audioFile(node.dragFile) : { id: node.dragSample };
  function addChannel(node, target) {
    stop();
    actions.addSamplerFromFile([source(node)], target);
  }
  function editCopy(node) {
    stop();
    if (node.dragFile != null) actions.editSampleFile(source(node));
    else actions.editSample(node.dragSample);
  }
  function sampleNode(node) {
    node.onDbl = () => addChannel(node);
    node.onContext = (e) => {
      const target = store.selectedChannel;
      const replace = target?.type === 'sampler' && !target.slices?.length && !target.zones?.length;
      showMenu([
        { label: 'Edit a copy…', action: () => editCopy(node) },
        { label: 'Open in new sampler', action: () => addChannel(node) },
        ...(replace ? [{ label: 'Replace sample in ' + target.name, action: () => addChannel(node, target) }] : []),
        ...(node.dragFile != null ? [{ label: 'Add to project samples', action: () => actions.importSamples([source(node)]) }] : []),
      ], e.clientX, e.clientY);
    };
    return node;
  }

  function choose(node, path, e) {
    if (sample(node)) {
      if (e.key === 'Enter') return;
      if (e.key === ' ' && selection?.path === path && monitor.playing) { stop(); return; }
      return open(node, path, !full && !e.altKey);
    }
    clear();
    const voice = node.onClick?.();
    if (voice && engine.voices.has(voice)) instrument = voice;
  }
  function navigate(node, path) {
    stop();
    if (auto && sample(node)) timer = setTimeout(() => open(node, path, !full), 100);
  }
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { stop(); e.preventDefault(); e.stopPropagation(); }
    if (e.key === ' ') e.stopPropagation();
  });
  app.on('browser', () => { if (!app.browserVisible()) clear(); });
  app.transport.on('halt', stop);
  store.on('project', clear);
  return { el, options, sampleNode, choose, navigate, stop, clear };
}
