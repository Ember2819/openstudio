import { h, clamp, faderToGain, fmtDb } from '../util.js';
import { createKnob, hint, showAutomationMenu } from './knob.js';
import { showMenu, showMenuBelow } from './menu.js';
import { GROUP_COLORS, mixerTargets, setGroupVolume, setGroupFlag, validGroup } from '../mixergroups.js';
import { feeds } from '../mixerroutes.js';
import { dbToFader, undoGate, faderDrag } from './mixerlogic.js';
import { mixerValue } from './mixerfields.js';

const THUMB_H = 16;
const SCALE_MARKS = [6, 0, -6, -12, -24, -48].map((db) => [db > 0 ? `+${db}` : String(db), dbToFader(db)]);
/** CSS offset from the bottom of the fader for a position; the thumb's centre travels the same line. */
const faderOffset = (v) => `calc(${v} * (100% - ${THUMB_H}px) + ${THUMB_H / 2}px)`;

export function mixerStrip(i, store, meters, controls, onScreen) {
  const mixer = () => store.project.mixer;
  const m = () => mixer()[i];
  const label = h('span', { class: 'mx-label' });
  const number = h('span', { class: 'mx-number' }, i ? String(i).padStart(2, '0') : 'OUT');
  const name = h('button', {
    class: 'mx-name', 'data-hint': 'Select · Shift for range · Ctrl to toggle · Shift+wheel to move · double-click to rename',
  }, number, label);
  controls.bind(i, name);

  // a click on the knob that moves nothing leaves no undo step
  const panUndo = undoGate(store);
  const pan = createKnob({
    value: m().pan, min: -1, max: 1, def: 0, size: 24, bipolar: true, label: 'Pan',
    fmt: (v) => (Math.abs(v) < 0.01 ? 'Centered' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`),
    onStart: () => panUndo.arm(),
    target: { kind: 'mixer', track: i, param: 'pan' },
    onChange: (v) => { panUndo.commit(); m().pan = v; store.emit('mixer'); },
  });

  // fader
  const thumb = h('div', { class: 'mx-thumb' });
  const rail = h('div', { class: 'mx-rail' });
  const scale = h('div', { class: 'mx-scale' }, SCALE_MARKS.map(([t, v]) => h('span', { style: { bottom: faderOffset(v) } }, t)));
  const fader = h('div', { class: 'mx-fader', 'data-hint': 'Volume — drag, scroll or double-click to reset', role: 'slider', tabindex: 0, 'aria-label': i === 0 ? 'Master volume' : `Insert ${i} volume`, 'aria-valuemin': 0, 'aria-valuemax': 100 }, rail, thumb);
  const db = h('button', { class: 'mx-db', 'data-hint': 'Type an exact level in dB' });
  const showVol = (vol) => {
    thumb.style.bottom = `calc(${vol} * (100% - ${THUMB_H}px))`;
    const text = fmtDb(faderToGain(vol));
    fader.setAttribute('aria-valuenow', String(Math.round(vol * 100)));
    fader.setAttribute('aria-valuetext', `${text} dB`);
    db.textContent = text;
    db.setAttribute('aria-label', `${m().name}, set fader level, ${text} dB`);
  };
  // drags, wheel bursts, key bursts and resets are an undo step each, but only when they move something
  const volUndo = undoGate(store);
  // grouped tracks follow (Alt moves this one alone)
  const setVol = (v, alone = false) => {
    v = clamp(v, 0, 1);
    if (v === m().vol) return;
    volUndo.commit();
    const changed = setGroupVolume(mixer(), i, v, { alone, selection: controls.selection });
    hint.set(`${m().name} · ${fmtDb(faderToGain(m().vol))} dB${changed.length > 1 ? ' · ' + changed.length + ' faders' : ''}`);
    store.emit('mixer');
  };
  db.addEventListener('click', (e) => {
    controls.engage(i);
    const track = m(), vol = track.vol;
    const count = mixerTargets(mixer(), i, { alone: e.altKey, selection: controls.selection }).length;
    mixerValue(track.name, vol, (value) => {
      if (track !== m() || m().vol !== vol) return;
      volUndo.arm();
      setVol(value, e.altKey);
      hint.clear();
    }, false, count > 1 ? `${count} faders will move together. Hold Alt when opening to move one.` : '');
  });
  // pointer moves can come faster than frames: apply the latest once per frame
  let drag = null;
  let moveRaf = 0;
  const applyMove = () => {
    if (moveRaf) cancelAnimationFrame(moveRaf);
    moveRaf = 0;
    if (!drag?.pending) return;
    const { y, fine } = drag.pending;
    drag.pending = null;
    const r = faderDrag(drag.anchor, y, fine, m().vol);
    drag.anchor = r.anchor;
    setVol(r.vol, drag.alone);
  };
  const endDrag = () => { applyMove(); drag = null; };
  fader.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    controls.engage(i);
    fader.setPointerCapture?.(e.pointerId);
    volUndo.arm();
    drag = { anchor: { y: e.clientY, vol: m().vol, h: Math.max(1, fader.getBoundingClientRect().height - THUMB_H), fine: e.shiftKey }, alone: e.altKey, pending: null };
  });
  fader.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.pending = { y: e.clientY, fine: e.shiftKey };
    if (!moveRaf) moveRaf = requestAnimationFrame(applyMove);
  });
  fader.addEventListener('pointerup', endDrag);
  fader.addEventListener('pointercancel', endDrag);
  fader.addEventListener('lostpointercapture', endDrag);
  fader.addEventListener('dblclick', () => { volUndo.arm(); setVol(0.8, true); }); // a reset is for this track only
  fader.addEventListener('contextmenu', (e) => showAutomationMenu(e, { kind: 'mixer', track: i, param: 'vol' }));
  // keyboard: arrows (Shift finer), Page Up / Down, Home / End, Delete back to 0 dB; Alt for this track alone
  fader.addEventListener('keydown', (e) => {
    if (e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); db.click(); return; }
    const d = e.shiftKey ? 0.002 : 0.01;
    const vol = m().vol;
    const to = { ArrowUp: vol + d, ArrowRight: vol + d, ArrowDown: vol - d, ArrowLeft: vol - d, PageUp: vol + 0.05, PageDown: vol - 0.05, Home: 0, End: 1, Delete: 0.8, Backspace: 0.8 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    volUndo.burst();
    setVol(to, e.altKey || e.key === 'Delete' || e.key === 'Backspace');
    hint.clear();
  });

  const s = meters.make(i, !onScreen || i === 0);
  const { meter, readout } = s;

  // the whole scale | fader | meter column takes the wheel, so it never scrolls the mixer by accident
  const faderWrap = h('div', { class: 'mx-fader-wrap' }, scale, fader, h('div', { class: 'mx-meter-box' }, meter));
  faderWrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    volUndo.burst();
    setVol(m().vol - Math.sign(e.deltaY) * 0.02, e.altKey);
  }, { passive: false });
  faderWrap.addEventListener('pointerleave', () => { if (!drag) hint.clear(); });

  const muteBtn = h('button', { class: 'mx-btn mute', 'data-hint': 'Mute' }, 'M');
  const soloBtn = h('button', { class: 'mx-btn solo', 'data-hint': 'Solo' }, 'S');
  const flag = (key, e) => {
    store.checkpoint();
    setGroupFlag(mixer(), i, key, !m()[key], { alone: e.altKey, selection: controls.selection });
    store.emit('mixer');
  };
  muteBtn.addEventListener('click', (e) => flag('mute', e));
  soloBtn.addEventListener('click', (e) => flag('solo', e));

  const fx = h('button', { class: 'mx-fx-toggle', 'data-hint': 'Enable or bypass all effects on the selected tracks' });
  fx.addEventListener('click', (e) => controls.bypass(i, e.altKey));
  const output = h('button', { class: 'mx-output' });
  const routeOptions = () => {
    const items = controls.routingItems(i);
    return items.length ? items : controls.options(i);
  };
  output.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(routeOptions(), e.clientX, e.clientY);
  });
  output.addEventListener('click', (e) => {
    const from = [...controls.selection].filter(Boolean);
    if (from.includes(i) || !from.length) { showMenuBelow(output, routeOptions()); return; }
    const action = e.shiftKey ? 'only' : from.every((j) => feeds(mixer()[j], i)) ? 'remove' : 'add';
    controls.route(i, action, from);
  });

  const el = h('div', { class: `mx-strip${i === 0 ? ' master' : ''}`, dataset: { track: i }, role: 'group' },
    name, h('div', { class: 'mx-btns' }, muteBtn, i ? soloBtn : null),
    h('div', { class: 'mx-pan-row' }, pan, fx),
    readout, faderWrap, db, output);
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || name.contains(e.target) || output.contains(e.target)) return;
    if (e.target === meter && (e.shiftKey || e.ctrlKey || e.metaKey)) controls.select(i, e);
    else controls.engage(i);
  });
  pan.addEventListener('pointerdown', (e) => { if (e.button === 0) controls.engage(i); });
  Object.assign(s, { el, name, fader, active: false, shown: {} });

  // write only what changed: a fader drag emits 'mixer' every frame, and every strip hears it
  const shown = s.shown;
  s.refresh = ({ fed, inputs, selection, active: current, used, from, monitor }) => {
    const mm = m();
    if (shown.pan !== mm.pan) { shown.pan = mm.pan; pan.setValue(mm.pan); }
    if (shown.vol !== mm.vol) { shown.vol = mm.vol; showVol(mm.vol); }
    if (shown.mute !== mm.mute) { shown.mute = mm.mute; muteBtn.classList.toggle('on', !!mm.mute); muteBtn.setAttribute('aria-pressed', String(!!mm.mute)); el.classList.toggle('muted', !!mm.mute); }
    if (shown.solo !== mm.solo) { shown.solo = mm.solo; soloBtn.classList.toggle('on', !!mm.solo); soloBtn.setAttribute('aria-pressed', String(!!mm.solo)); }
    const active = fed.has(i);
    if (shown.active !== active) { shown.active = s.active = active; el.classList.toggle('routed', active); }
    const selected = selection.has(i);
    const lead = current === i;
    if (shown.selected !== selected) {
      shown.selected = selected;
      el.classList.toggle('selected', selected);
      name.setAttribute('aria-pressed', String(selected));
    }
    if (shown.lead !== lead) {
      shown.lead = lead;
      el.classList.toggle('current', lead);
      for (const control of [name, muteBtn, soloBtn, pan, fx, readout, fader, db, output]) control.tabIndex = lead ? 0 : -1;
    }
    const hide = !!used && !used.has(i) && !selected;
    if (shown.hide !== hide) { shown.hide = hide; el.hidden = hide; meters.scheduleSize(); }
    const src = inputs[i], single = src.channels.length === 1 && !src.receives.length && !src.lanes.length ? src.channels[0] : null;
    const lane = src.lanes.length === 1 ? store.project.playlist.tracks[src.lanes[0]] : null;
    const color = mm.color || (i ? single?.color || lane?.color || src.pads[0]?.channel.color : 'var(--accent)') || 'var(--line-soft)';
    if (shown.color !== color) { shown.color = color; el.style.setProperty('--tc', color); }
    const title = mm.name === 'Insert ' + i ? (single?.name || lane?.name || mm.name) : mm.name;
    if (shown.name !== title) {
      shown.name = title;
      label.textContent = title;
      const id = i ? 'Insert ' + i + (title === 'Insert ' + i ? '' : ', ' + title) : title;
      name.setAttribute('aria-label', id);
      el.setAttribute('aria-label', id);
      name.title = id;
      for (const [control, text] of [[pan, 'Pan'], [muteBtn, 'Mute'], [soloBtn, 'Solo'], [fader, 'Volume']])
        control.setAttribute('aria-label', text + ' ' + id);
      db.setAttribute('aria-label', `${id}, set fader level, ${db.textContent} dB`);
    }
    const count = mm.fx.reduce((n, slot) => n + !!slot, 0);
    if (shown.count !== count || shown.off !== !!mm.bypass) {
      shown.count = count;
      shown.off = !!mm.bypass;
      fx.disabled = !count && !mm.bypass;
      fx.textContent = count ? 'FX ' + count : 'FX';
      fx.setAttribute('aria-pressed', String(!!count && !mm.bypass));
      fx.setAttribute('aria-label', `Effects ${i ? 'insert ' + i : 'master'}, ${count} loaded`);
    }
    const listening = monitor === i;
    if (shown.listening !== listening) { shown.listening = listening; el.classList.toggle('monitor', listening); }
    const isSource = from.length && selected;
    const dest = from.length && !selected;
    const sent = dest && from.filter((j) => feeds(mixer()[j], i)).length;
    const state = isSource ? 'source' : dest ? (sent === from.length ? 'linked' : sent ? 'some' : 'available') : 'summary';
    const sends = !dest && Object.keys(mm.sends);
    const text = dest ? (sent === from.length ? 'Sent' : sent ? 'Some' : 'Send') : !i ? 'Stereo' :
      (mm.master !== false ? 'Master' + (sends.length ? ' +' + sends.length : '') : sends.length === 1 ? 'Bus ' + sends[0] : sends.length ? sends.length + ' outs' : 'No out');
    const hintText = dest ? `${sent === from.length ? 'Disconnect from' : 'Send to'} ${title} · Shift for this output only · right-click for sidechain`
      : `${title} · ${text} · track options`;
    if (shown.output !== state || shown.hint !== hintText) {
      shown.output = state;
      shown.hint = hintText;
      output.textContent = text;
      output.dataset.state = state;
      output.dataset.hint = hintText;
      output.setAttribute('aria-label', hintText);
      if (dest) output.setAttribute('aria-pressed', sent === from.length ? 'true' : sent ? 'mixed' : 'false');
      else output.removeAttribute('aria-pressed');
    }
    const g = validGroup(mm.group) ? mm.group : 0;
    if (shown.group !== g) {
      shown.group = g;
      el.classList.toggle('grouped', !!g);
      el.style.setProperty('--group', g ? GROUP_COLORS[g - 1] : 'transparent');
      name.dataset.group = g ? `G${g}` : '';
    }
  };
  return s;
}
