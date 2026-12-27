import { h, noteName, clamp } from '../util.js';
import { T } from '../theme.js';
import { recentNotes, recoverNotes, scoreNotes } from '../scorelog.js';
import { playScore } from '../audio/scorepreview.js';
import { watchProject } from '../projectio.js';
import { sizeCanvas } from './draw.js';
import { timeGrid } from './snap.js';
import { readableInk } from './clipcolors.js';
import { icon } from './icons.js';
import { pickerDialog, confirmDialog, messageDialog } from './dialog.js';

const WIDTH = 512, HEIGHT = 126, LEFT = 35, SPAN = WIDTH - LEFT - 8;
const option = (value, label) => h('option', { value }, label);
const field = (title, control) => h('label', { class: 'score-field' }, title, h('span', { class: 'select-field' }, control));
const elapsed = (seconds) => {
  const tenths = Math.round(seconds * 10);
  return Math.floor(tenths / 600) + ':' + ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
};
const count = (n) => n + (n === 1 ? ' note' : ' notes');

function draw(canvas, store, notes, end) {
  const ctx = canvas.getContext('2d');
  sizeCanvas(canvas, ctx, WIDTH, HEIGHT);
  ctx.fillStyle = T.gridA;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = T.gridB;
  ctx.fillRect(0, 99, WIDTH, HEIGHT - 99);
  let low = 127, high = 0;
  const colors = new Map();
  for (const n of notes) {
    low = Math.min(low, n.p);
    high = Math.max(high, n.p);
    if (!colors.has(n.channel)) colors.set(n.channel, readableInk(T.gridA, store.channel(n.channel)?.color ?? T.accent, 2.75));
  }
  if (!notes.length) return;
  const scale = SPAN / end;
  const row = Math.min(16, 88 / (high - low + 1));
  const y = (p) => 49 + row * ((high + low) / 2 - p);
  const height = clamp(row - 2, 2, 10);
  ctx.font = '10px "Noto Sans", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = T.text2;
  ctx.fillText(noteName(high), 6, y(high));
  if (low !== high) ctx.fillText(noteName(low), 6, y(low));
  ctx.fillText('Vel', 6, 111);
  for (const line of timeGrid(0, SPAN, scale, store.beatSteps, store.barSteps, 0).lines) {
    ctx.fillStyle = line.level === 'bar' ? T.gridLineBar : line.level === 'beat' ? T.gridLineBeat : T.gridLineStep;
    ctx.fillRect(LEFT + Math.floor(line.x), 0, 1, HEIGHT);
  }
  for (const n of notes) {
    ctx.fillStyle = colors.get(n.channel);
    const x = LEFT + Math.round(n.s * scale);
    ctx.fillRect(x, Math.round(y(n.p) - height / 2), Math.max(2, Math.round(n.l * scale) - 1), height);
    ctx.fillRect(x, HEIGHT - 3, 2, -Math.max(1, Math.round(20 * n.v)));
  }
}

export async function scoreDialog(app) {
  const { store, transport } = app;
  const log = app.input.scoreLog;
  if (!log.enabled) {
    if (await confirmDialog('Remember played notes?', 'Keep up to 30 minutes of instrument notes in memory. The log clears when you switch projects or quit.', 'Enable score log')) log.setEnabled(true);
    return;
  }
  const take = log.snapshot();
  if (!take.notes.length) {
    await messageDialog('No recent notes', 'Play an instrument from MIDI, your typing keyboard, the on-screen keys or pads. You can recover up to 30 minutes of notes here, even with Record off.');
    return;
  }
  const busy = () => transport.recording && (transport.playing || transport.pending);
  if (busy()) return messageDialog('Recording in progress', 'Stop recording before recovering a performance.');
  const unchanged = watchProject(store, { selection: true });
  const pat = store.currentPattern;
  const bpm = store.project.bpm;
  let notes, end, stop, offset = 0;
  const passages = take.phrases.map(({ from, to, end }, i) => {
    const age = Math.floor((take.now - end) / 1000);
    const ago = age < 60 ? 'just now' : Math.floor(age / 60) + ' min ago';
    const name = i === take.phrases.length - 1 ? 'Last phrase' : 'Phrase ' + (i + 1);
    return option('phrase-' + i, `${name} · ${count(to - from)} · ${ago}`);
  }).reverse();
  const range = h('select', { class: 'score-range', onChange: refresh },
    h('optgroup', { label: 'Recent phrases' }, passages.slice(0, 32)),
    h('optgroup', { label: 'All instruments over time' }, [2, 5, 10, 20, 30].map((n) => option(String(n), 'Last ' + n + ' minutes'))));
  const channel = h('select', { class: 'score-channel', onChange: refresh });
  const grid = h('select', { class: 'score-grid', onChange: refresh },
    option('0', 'As played'), option('0.5', 'Snap to ½ step'), option('1', 'Snap to step'),
    option(String(store.beatSteps / 3), 'Snap to ⅓ beat'), option(String(store.beatSteps), 'Snap to beat'));
  const destination = h('select', { class: 'score-destination', onChange: summary }, option('new', 'New pattern'),
    option('merge', 'Layer on ' + pat.name), option('append', 'Append to ' + pat.name));
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const cursor = h('div', { class: 'score-cursor' });
  const plot = h('div', { class: 'score-plot', 'data-hint': 'Click to listen from this point' }, canvas, cursor);
  const status = h('div', { class: 'score-status', role: 'status' });
  const info = h('span', { class: 'score-info' });
  const clock = h('span', { class: 'score-clock' });
  const back = h('button', { class: 'btn', 'data-hint': 'Return to first note', onClick: () => seek(0) }, icon('restart'));
  const listen = h('button', { class: 'btn score-listen', onClick: () => stop ? halt() : play() });
  const clear = h('button', { class: 'btn score-clear', onClick: async () => {
    halt();
    if (await confirmDialog('Clear score log?', 'Forget all played notes in this project’s log. Patterns stay unchanged.', 'Clear log')) {
      if (store.session === session) log.clear();
      close();
    }
  } }, 'Clear log…');
  const commit = h('button', { class: 'btn primary score-commit', onClick: () => close(true) }, 'Recover notes');
  const session = store.session;
  const { done, close } = pickerDialog('Recover played notes', [
    h('div', { class: 'score-options' }, field('Passage', range), field('Instrument', channel)),
    plot,
    h('div', { class: 'score-controls' }, back, listen, clock, info),
    h('div', { class: 'score-options' }, field('Destination', destination), field('Timing', grid)),
    status,
    h('div', { class: 'score-actions' }, clear, h('button', { class: 'btn', onClick: () => close() }, 'Cancel'), commit),
  ], 'score-dialog');

  function position(step) {
    cursor.hidden = !step || !notes.length;
    cursor.style.left = (LEFT + SPAN * step / (end || 1)) + 'px';
    clock.textContent = elapsed(step * 15 / bpm) + ' / ' + elapsed(end * 15 / bpm);
  }
  function halt(error) {
    stop?.();
    stop = null;
    position(offset);
    listen.replaceChildren(icon('play'), 'Listen');
    listen.setAttribute('aria-pressed', 'false');
    if (error) status.textContent = error.message;
  }
  function play() {
    if (!notes.length || stop) return;
    if (busy() || !unchanged()) { status.textContent = 'The project changed. Reopen the score log to review it.'; return; }
    if (transport.playing) transport.pause();
    stop = playScore(app, notes, offset, end, position, halt);
    listen.replaceChildren(icon('stop'), 'Stop');
    listen.setAttribute('aria-pressed', 'true');
  }
  function seek(step) {
    const playing = !!stop;
    offset = step;
    halt();
    if (playing) play();
  }
  plot.addEventListener('click', (e) => {
    if (!notes.length) return;
    const step = clamp((e.clientX - canvas.getBoundingClientRect().left - LEFT) / SPAN, 0, 1) * end;
    const hit = notes.findLast((n) => n.s <= step && n.s + n.l > step);
    seek(hit?.s ?? notes.find((n) => n.s >= step)?.s ?? notes.at(-1).s);
    play();
  });
  function summary() {
    const bar = destination.value === 'append' ? 1 + store.patternSteps(pat) / store.barSteps : 1;
    const target = destination.value === 'new' ? 'Open a new pattern in Pattern mode.'
      : `Start at bar ${bar} in ${pat.name}. Existing notes stay in place.`;
    status.textContent = notes.length ? `${count(notes.length)} · ${target}`
      : 'No notes in this interval. Choose a longer interval or an earlier phrase.';
    commit.disabled = listen.disabled = back.disabled = !notes.length;
  }
  function refresh() {
    const events = recentNotes(take, range.value);
    const used = new Set(events.map((n) => n.channel));
    const prev = channel.value;
    channel.replaceChildren(option('all', `All instruments (${used.size})`),
      ...store.project.channels.filter((ch) => used.has(ch.id)).map((ch) => option(String(ch.id), ch.name)));
    if (used.has(Number(prev))) channel.value = prev;
    const subset = channel.value === 'all' ? events : events.filter((n) => n.channel === +channel.value);
    notes = scoreNotes(subset, bpm, +grid.value ? 'shift' : 'free', +grid.value);
    end = notes.reduce((max, n) => Math.max(max, n.s + n.l), 0);
    offset = 0;
    halt();
    draw(canvas, store, notes, end);
    const bars = Math.ceil(end / store.barSteps - 1e-6);
    info.textContent = `${bars} ${bars === 1 ? 'bar' : 'bars'} · ${bpm} BPM`;
    summary();
  }

  refresh();
  const off = ['project', 'channels'].map((event) => store.on(event, () => { halt(); close(); }));
  off.push(transport.on('change', () => { if (transport.playing) halt(); }));
  const apply = await done;
  for (const remove of off) remove();
  halt();
  if (!apply) return;
  if (busy() || !unchanged()) return messageDialog('The project changed', 'Reopen the score log to review the passage again.');
  try {
    if (destination.value === 'new') transport.pause();
    const { selection } = recoverNotes(store, notes, destination.value);
    if (destination.value === 'new') {
      transport.setMode('pattern');
      transport.seek(0);
    }
    app.editors.piano.select(selection);
    app.editors.piano.revealSelection();
  } catch (error) { await messageDialog('Could not recover notes', error.message); }
}
