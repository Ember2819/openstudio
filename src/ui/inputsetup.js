import { h, clamp } from '../util.js';
import { inputDelay } from '../audio/recorder.js';
import { trackLabel } from '../tracksearch.js';
import { pickerDialog } from './dialog.js';
import { pickTrack } from './trackpicker.js';
import { icon } from './icons.js';

const percent = (v) => clamp(1 + 20 * Math.log10(v) / 60, 0, 1);
const db = (v) => v < 0.001 ? '−∞' : (20 * Math.log10(v)).toFixed(1);
const text = (el, s) => { if (el.textContent !== s) el.textContent = s; };

function meter(lane) {
  const fill = h('i'), line = h('b'), peak = h('output', { 'aria-label': lane + ' peak in dB' });
  const bar = h('div', { class: 'in-bar', role: 'meter', 'aria-label': lane + ' input level in dB', 'aria-valuemin': '-60', 'aria-valuemax': '0' }, fill, line);
  const row = h('div', { class: 'in-level' }, h('span', {}, lane[0]), bar, peak);
  return {
    row,
    update(value, max, active) {
      row.classList.toggle('unused', !active);
      fill.style.width = (1 - percent(value)) * 100 + '%';
      line.style.left = percent(max) * 100 + '%';
      line.hidden = max < 0.001;
      peak.classList.toggle('over', max >= 1);
      text(peak, db(max));
      bar.setAttribute('aria-valuenow', String(Math.round(percent(value) * 60) - 60));
    },
  };
}

/** Settings are applied as they are changed. The level check opens the
 * device only for this dialog. Arming or monitoring is always explicit. */
export async function inputSetup(app) {
  const { store, transport, engine, recorder: rec } = app;
  const session = store.session;
  const device = h('select', { 'aria-label': 'Input device', onChange: () => rec.setDevice(device.value) });
  const check = h('button', { class: 'btn in-check', onClick: () => {
    rec.testInput(!rec.testing);
    refresh();
  } });
  const meters = [meter('Left'), meter('Right')];
  const status = h('span', { role: 'status' });
  const reset = h('button', { class: 'in-reset', onClick: () => rec.peaks.fill(0), title: 'Clear both peak readings' }, 'Reset peaks');
  const display = h('div', { class: 'in-levels' },
    h('div', { class: 'in-level-head' }, status, reset),
    meters.map((m) => m.row),
    h('div', { class: 'in-scale', 'aria-hidden': 'true' }, h('span'),
      h('div', {}, [-60, -48, -36, -24, -12, 0].map((value) => h('span', {}, String(value)))), h('span', {}, 'dB')));
  const modes = [['stereo', 'Stereo'], ['left', 'Left'], ['right', 'Right']].map(([value, label]) => h('button', {
    dataset: { value }, 'aria-label': label + (value === 'stereo' ? '' : ' mono'), onClick: () => rec.setLayout(value),
  }, label));
  const destination = h('span');
  const route = h('button', { class: 'btn in-route', onClick: () => pickTrack(store, 'Playback and monitor route',
    { current: rec.recordTrack, monitor: rec.monitorTrack }, (i) => rec.setRecordTrack(i)) }, icon('mixer'), destination, icon('chevronDown'));
  const monitor = h('button', { class: 'btn in-monitor', onClick: () => {
    engine.ensure();
    rec.setMonitor(rec.monitorTrack == null ? rec.recordTrack : null);
    refresh();
  } }, icon('speaker'), h('span', {}, 'Monitor'));
  const correction = h('input', { type: 'number', min: -500, max: 500, step: 0.1, 'aria-label': 'Timing correction in milliseconds',
    value: String(rec.correction), onChange: () => {
      const value = Math.round(correction.valueAsNumber * 10) / 10;
      rec.setCorrection(value);
      correction.value = String(rec.correction);
    } });
  const total = h('span');
  const zero = h('button', { class: 'in-zero', onClick: () => { rec.setCorrection(0); correction.value = String(rec.correction); } }, 'Reset');
  const armed = () => transport.recordAudio && transport.recording;
  const arm = h('button', { class: 'btn in-arm', onClick: () => {
    if (armed()) transport.setRecordAudio(false);
    else {
      engine.ensure();
      transport.setRecordAudio(true);
      transport.setRecording(true);
    }
    refresh();
  } }, icon('record'), h('span'));
  const hint = h('span');
  const finish = h('button', { class: 'btn in-done', onClick: () => close() }, 'Done');
  const { close, done } = pickerDialog('Audio input', [
    h('div', { class: 'in-device' }, h('div', { class: 'select-field' }, device), check),
    display,
    h('div', { class: 'in-routing' },
      h('div', { class: 'in-layout' }, h('b', {}, 'Record channels'),
        h('div', { role: 'group', 'aria-label': 'Record channels' }, modes)),
      h('div', {}, h('b', {}, 'Playback and monitoring'), route)),
    h('div', { class: 'in-listen' }, monitor, h('span', {}, 'Use headphones while monitoring. Recordings stay dry.')),
    h('div', { class: 'in-timing' }, h('div', {}, h('b', {}, 'Timing correction'), total),
      h('label', {}, correction, 'ms'), zero),
    h('div', { class: 'in-help' }, 'Increase the correction if recordings play back late.'),
    h('div', { class: 'in-footer' }, arm, hint, finish),
  ], 'in-setup');

  function devices() {
    const list = rec.known.filter((item) => item.id && item.id !== 'default');
    if (rec.deviceId && !list.some((item) => item.id === rec.deviceId)) list.unshift({ id: rec.deviceId, name: 'Saved input' });
    device.replaceChildren(h('option', { value: '' }, 'System default input'),
      list.map(({ id, name }) => h('option', { value: id }, name)));
    device.value = rec.deviceId;
    device.title = device.selectedOptions[0]?.textContent || '';
  }

  function refresh() {
    if (store.session !== session) return close();
    const busy = rec.capturing, listening = rec.monitorTrack != null;
    const i = rec.recordTrack;
    const name = trackLabel(i, store.project.mixer[i].name);
    text(destination, name);
    route.setAttribute('aria-label', 'Playback and monitoring through ' + name);
    route.title = name;
    for (const button of modes) {
      button.disabled = busy;
      button.setAttribute('aria-pressed', String(button.dataset.value === rec.layout));
    }
    route.disabled = correction.disabled = zero.disabled = device.disabled = busy;
    arm.disabled = !!(transport.playing || transport.pending || busy);
    text(arm.lastChild, armed() ? 'Disarm audio' : 'Arm audio');
    arm.setAttribute('aria-pressed', String(armed()));
    check.disabled = !rec.testing && (armed() || listening || busy);
    text(check, rec.testing ? 'End check' : 'Check levels');
    monitor.setAttribute('aria-pressed', String(listening));
    text(monitor.lastChild, listening ? 'Monitor on' : 'Monitor off');
    text(hint, busy ? 'Stop to change inputs.' : listening ? 'Monitoring stays on after closing.' : armed() ? 'Press Play to record.' : '');
    updateStatus();
    const ms = (offset) => (inputDelay(engine, offset) * 1000).toFixed(1);
    text(total, 'Automatic ' + ms(0) + ' ms  ·  Total ' + ms(rec.correction) + ' ms');
    if (device.value !== rec.deviceId) devices();
  }

  function updateStatus() {
    const state = !rec.armed ? rec.opening ? 'Opening input…' : 'Input off' : !rec.active ? 'Input live' :
      rec.active.from > engine.ctx.currentTime ? 'Armed' : 'Capturing';
    text(status, state + (rec.armed ? '  ·  ' + engine.ctx.sampleRate / 1000 + ' kHz' : ''));
    display.classList.toggle('live', rec.armed);
  }

  function draw() {
    updateStatus();
    meters[0].update(rec.levels[0], rec.peaks[0], rec.layout !== 'right');
    meters[1].update(rec.levels[1], rec.peaks[1], rec.layout !== 'left');
  }

  const off = [rec.on('change', refresh), rec.on('devices', devices), store.on('monitor', refresh),
    store.on('project', refresh), store.on('mixer', refresh), transport.on('change', refresh), app.on('recording', refresh)];
  devices();
  refresh();
  draw();
  rec.refreshDevices();
  device.focus();
  const timer = setInterval(draw, 65);
  await done;
  clearInterval(timer);
  off.forEach((release) => release());
  await rec.testInput(false);
}
