import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, fakeWindowManager, FakeEvent, counters, resetCounters, runFrames, runIdle, pending } from './mixer-fakedom.mjs';
import { faderToGain } from '../src/util.js';
import {
  dbToFader, undoGate, fedTracks, faderDrag, sendMenu, meterState, stepMeter, meterFrame, meterQuiet, METER_FRAME,
} from '../src/ui/mixerlogic.js';

// ------------------------------------------------------------------ the pure parts
test('dbToFader is the inverse of the fader law', () => {
  for (const db of [6, 3, 0, -6, -12, -24, -48]) assert.ok(Math.abs(20 * Math.log10(faderToGain(dbToFader(db))) - db) < 1e-9, `${db} dB`);
});

test('undo gate: one step per gesture, none for a gesture that changes nothing', () => {
  let steps = 0;
  let t = 0;
  const store = { undoStack: [], checkpoint() { this.undoStack.push(++steps); } };
  const g = undoGate(store, { now: () => t });
  g.arm();
  assert.equal(steps, 0, 'arming alone (a click) takes no step');
  g.commit(); g.commit(); g.commit();
  assert.equal(steps, 1, 'a drag is one step');
  g.commit();
  assert.equal(steps, 1, 'nothing more until the next gesture');
  // bursts (keys, wheel): one step until they pause
  g.burst(); g.commit(); t += 100; g.burst(); g.commit(); t += 500; g.burst(); g.commit();
  assert.equal(steps, 2);
  t += 700; g.burst(); g.commit();
  assert.equal(steps, 3, 'a pause starts a new step');
  t += 700; g.burst(); // a key at an end stop: no change, no step...
  assert.equal(steps, 3);
  t += 100; g.burst(); g.commit(); // ...but the next key in that burst still takes it
  assert.equal(steps, 4);
  store.undoStack.pop(); // an undo mid-burst...
  t += 100; g.burst(); g.commit();
  assert.equal(steps, 5, '...and the next key is a new step, not lost');
  store.checkpoint(); // another edit mid-burst
  t += 100; g.burst(); g.commit();
  assert.equal(steps, 7);
  t += 100; g.burst(); g.commit();
  assert.equal(steps, 7);
  const other = undoGate(store, { now: () => t });
  other.arm(); other.commit(); // another control's step in between...
  t += 100; g.burst(); g.commit();
  assert.equal(steps, 9, '...so this burst goes on in a step of its own');
});

test('fed tracks: channels, audio clips, the monitor and everything they send to', () => {
  const mixer = Array.from({ length: 10 }, () => ({ sends: {} }));
  const project = {
    mixer,
    channels: [{ mixer: 1 }, { mixer: 2 }, { mixer: 99 }, { mixer: -1 }, {}],
    playlist: { tracks: [{ mixer: 0 }, { mixer: 5 }, { mixer: 6 }], clips: [{ type: 'audio', track: 1 }, { type: 'pattern', track: 2 }] },
  };
  mixer[1].sends = { 3: 0.8 };
  mixer[3].sends = { 4: 0.5 };
  mixer[4].sends = { 1: 0.5 }; // a loop the store would refuse: still terminates
  mixer[8].sends = { 9: 0.8 }; // 8 is fed by nothing, so its send carries no sound
  assert.deepEqual([...fedTracks(project)].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
  assert.ok(fedTracks(project, [7]).has(7), 'the input monitor');
  project.channels[1].pads = [{ mixer: 8, layers: [{ voice: 'kick' }] }, { mixer: 7, layers: [] }];
  assert.deepEqual([...fedTracks(project)].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 8, 9]);
  assert.ok(!fedTracks(project).has(6), 'a playlist track with only pattern clips carries no audio of its own');
});

test('fader drag: Shift is fine control and changing it mid-drag never jumps', () => {
  let anchor = { y: 300, vol: 0.5, h: 200, fine: false };
  let r = faderDrag(anchor, 200, false, 0.5);
  assert.equal(r.vol, 1);
  r = faderDrag(anchor, 250, false, 0.5);
  assert.equal(r.vol, 0.75);
  anchor = r.anchor;
  r = faderDrag(anchor, 250, true, 0.75); // Shift pressed: same pointer position, same level
  assert.equal(r.vol, 0.75);
  anchor = r.anchor;
  r = faderDrag(anchor, 150, true, 0.75);
  assert.ok(Math.abs(r.vol - 0.85) < 1e-12, 'fine moves 0.2x');
  anchor = r.anchor;
  r = faderDrag(anchor, 150, false, 0.85); // Shift released
  assert.ok(Math.abs(r.vol - 0.85) < 1e-12);
});

test('send menu: every destination stays reachable', () => {
  const items = Array.from({ length: 124 }, (_, k) => ({ d: k + 2, label: `Insert ${k + 2}` }));
  const menu = sendMenu(items);
  assert.equal(menu.length, 5);
  assert.equal(menu[0].label, 'Inserts 2–26');
  assert.deepEqual(menu.flatMap((m) => m.submenu.map((x) => x.d)), items.map((x) => x.d));
  assert.equal(sendMenu(items.slice(0, 12)).length, 12, 'a short list stays flat');
});

test('meter ballistics: attack, release, peak hold, clip latch; equal frames are skipped', () => {
  const st = meterState();
  const f = new Array(METER_FRAME).fill(NaN);
  stepMeter(st, [0.5, 1.2], 0);
  assert.deepEqual(st.level, [0.5, 1.2]);
  assert.ok(st.clip, 'over 0 dB latches the clip');
  assert.ok(meterFrame(st, 200, 200, f));
  assert.equal(f[5], 1, 'a hold over 0 dB is drawn hot');
  stepMeter(st, [0, 0], 100);
  assert.ok(Math.abs(st.level[0] - 0.44) < 1e-12, 'releases smoothly');
  assert.equal(st.hold[0], 0.5, 'the hold stays put...');
  stepMeter(st, [0, 0], 1700);
  assert.ok(st.hold[0] < 0.5, '...then falls after 1.5 s');
  assert.ok(st.clip, 'the clip stays latched');
  const quiet = meterState();
  meterFrame(quiet, 200, 200, f);
  assert.ok(meterQuiet(quiet));
  assert.equal(meterFrame(quiet, 200, 200, f), false, 'an unchanged frame needs no redraw');
});

// ------------------------------------------------------------------ the mixer window
installFakeDom();
const { Store } = await import('../src/state.js');
const { createMixer } = await import('../src/ui/mixer.js');
const { MIXER_TRACKS } = await import('../src/state.js');

function setup({ visible = false } = {}) {
  const store = new Store();
  const wm = fakeWindowManager();
  const levels = new Map();
  const reads = [];
  const engine = { readLevels: (i) => { reads.push(i); return levels.get(i) || [0, 0]; }, syncFx() {}, resetFx() {} };
  let emits = 0;
  store.on('mixer', () => emits++);
  const app = { store, wm, engine, actions: { openEffect() {} } };
  if (visible) wm.create({ id: 'dummy' });
  const mixer = createMixer(app);
  const win = wm.get('mixer');
  const body = win.body;
  const strip = (i) => body.find((el) => el.classList.contains('mx-strip') && el.dataset.track === String(i));
  const strips = () => body.findAll((el) => el.classList.contains('mx-strip'));
  const q = (el, cls) => el.find((x) => x.classList.contains(cls));
  const fire = (el, type, init) => el.dispatchEvent(new FakeEvent(type, init));
  return { store, wm, win, body, mixer, strip, strips, q, fire, levels, reads, emits: () => emits };
}

test('the mixer builds just the visible strips and a bounded margin, even when idle', () => {
  resetCounters();
  const t = setup();
  assert.equal(t.strips().length, 0, 'startup builds no strips');
  assert.equal(counters.canvases, 0, 'and no meter canvases');
  t.store.project.mixer[3].group = 2;
  t.store.project.mixer[4].name = 'Bass';
  t.store.emit('mixer');
  t.win.show();
  const first = t.strips().length;
  assert.ok(first >= 6 && first < 20, `the first strips at once (${first})`);
  runIdle();
  assert.equal(t.strips().length, first, 'offscreen strips stay unbuilt');
  assert.ok(t.strip(3).classList.contains('grouped') && t.q(t.strip(3), 'mx-name').dataset.group === 'G2', 'state set while hidden shows');
  assert.equal(t.q(t.strip(4), 'mx-label').textContent, 'Bass');
  assert.ok(t.strip(0).classList.contains('selected'));
  assert.equal(new Set(t.strips().map((s) => s.dataset.track)).size, first, 'each track once');
});

test('selecting a distant track mounts its neighbours without building intermediate strips', () => {
  const t = setup();
  t.win.show();
  t.store.project.selected.mixer = 110;
  t.store.emit('mixerSelection');
  assert.ok(t.strip(110)?.classList.contains('selected'));
  assert.equal(t.win.title, 'Mixer — Insert 110');
  runIdle();
  assert.equal(t.strip(1), null);
  assert.ok(t.strip(109) && t.strip(111));
  assert.ok(t.strips().length < 24);
});

test('scrolling across the whole mixer keeps controls bounded, in order and refreshed', () => {
  const t = setup(), scroll = t.q(t.body, 'mx-scroll');
  scroll.layoutWidth = 730;
  t.win.show();
  const jump = (col) => { scroll.scrollLeft = col * 73; t.fire(scroll, 'scroll'); };
  t.store.project.selected.mixer = 2;
  t.store.emit('mixerSelection');
  for (let col = 0; col < MIXER_TRACKS - 10; col += 5) {
    jump(col);
    const ids = t.strips().map((s) => Number(s.dataset.track));
    assert.ok(ids.length <= 24 && ids.includes(0) && ids.includes(2));
    for (let i = col + 1; i <= col + 10; i++) assert.ok(ids.includes(i));
    assert.deepEqual(ids, [...new Set(ids)].sort((a, b) => a - b));
  }
  assert.ok(!t.strip(1));
  t.store.project.mixer[1].name = 'Keys';
  t.store.emit('mixer');
  jump(0);
  assert.equal(t.q(t.strip(1), 'mx-label').textContent, 'Keys');
});

test('offscreen buses latch peaks before their first visit and Reset clears them everywhere', () => {
  const t = setup(), last = MIXER_TRACKS - 1;
  t.store.project.mixer[1].sends[last] = 0.8;
  t.win.show();
  const jump = (i) => { t.store.project.selected.mixer = i; t.store.emit('mixerSelection'); };
  t.levels.set(last, [1.5, 0.3]);
  t.mixer.update(); t.mixer.update();
  assert.ok(!t.strip(last));
  t.levels.clear();
  jump(last);
  assert.equal(t.q(t.strip(last), 'mx-peak').textContent, '+3.5');
  assert.ok(t.q(t.strip(last), 'mx-peak').classList.contains('hot'));
  jump(1);
  t.fire(t.q(t.body, 'mx-reset-peaks'), 'click');
  jump(last);
  assert.equal(t.q(t.strip(last), 'mx-peak').textContent, '−∞');
});

test('a mixer event touches only the strips that changed', () => {
  const t = setup();
  t.win.show();
  runIdle();
  resetCounters();
  t.store.project.mixer[5].vol = 0.5;
  t.store.emit('mixer');
  const writes = counters.classWrites + counters.styleWrites + counters.textWrites;
  assert.ok(writes <= 4, `one strip's fader and dB readout (${writes} DOM writes for ${MIXER_TRACKS} strips)`);
  assert.equal(t.q(t.strip(5), 'mx-fader').getAttribute('aria-valuenow'), '50');
});

test('fader: a click without a move leaves no undo step and keeps redo', () => {
  const t = setup();
  t.win.show();
  const { store } = t;
  store.checkpoint(); store.project.mixer[2].pan = 0.5; store.undo();
  assert.equal(store.redoStack.length, 1);
  const fader = t.q(t.strip(1), 'mx-fader');
  t.fire(fader, 'pointerdown', { clientY: 100 });
  t.fire(fader, 'pointerup', { clientY: 100 });
  assert.equal(store.undoStack.length, 0);
  assert.equal(store.redoStack.length, 1, 'redo survives a click');
});

test('fader drag: one undo step, moves applied once per frame, undo restores and the strip follows', () => {
  const t = setup();
  t.win.show();
  const { store } = t;
  const fader = t.q(t.strip(1), 'mx-fader');
  const before = t.emits();
  t.fire(fader, 'pointerdown', { clientY: 100 });
  for (let y = 99; y >= 90; y--) t.fire(fader, 'pointermove', { clientY: y });
  assert.equal(t.emits(), before, 'nothing until the frame');
  runFrames();
  assert.equal(t.emits(), before + 1, 'ten moves, one update');
  t.fire(fader, 'pointermove', { clientY: 80 });
  t.fire(fader, 'pointerup', { clientY: 80 }); // the last move is applied at once
  const vol = store.project.mixer[1].vol;
  assert.ok(Math.abs(vol - (0.8 + 20 / 184)) < 1e-9, `followed the pointer (${vol})`);
  assert.equal(store.undoStack.length, 1, 'one undo step');
  assert.equal(fader.getAttribute('aria-valuenow'), String(Math.round(vol * 100)));
  const stripBefore = t.strip(1);
  store.undo();
  assert.equal(store.project.mixer[1].vol, 0.8);
  assert.equal(t.strip(1), stripBefore, 'undo refreshes the strips, it does not rebuild them');
  assert.equal(t.q(t.strip(1), 'mx-fader').getAttribute('aria-valuenow'), '80');
});

test('fader drag moves the group; Alt moves the track alone; Shift mid-drag does not jump', () => {
  const t = setup();
  t.win.show();
  const mx = t.store.project.mixer;
  mx[1].group = 1; mx[2].group = 1;
  t.store.emit('mixer');
  const fader = t.q(t.strip(1), 'mx-fader');
  t.fire(fader, 'pointerdown', { clientY: 100 });
  t.fire(fader, 'pointermove', { clientY: 54 });
  t.fire(fader, 'pointerup');
  assert.ok(Math.abs(mx[1].vol - 1.0) < 1e-9 && Math.abs(mx[2].vol - 1.0) < 1e-9 && mx[3].vol === 0.8);
  t.fire(fader, 'pointerdown', { clientY: 100, altKey: true });
  t.fire(fader, 'pointermove', { clientY: 192 });
  t.fire(fader, 'pointerup');
  assert.ok(Math.abs(mx[1].vol - 0.5) < 1e-9 && Math.abs(mx[2].vol - 1.0) < 1e-9, 'Alt: alone');
  t.fire(fader, 'pointerdown', { clientY: 100, altKey: true });
  t.fire(fader, 'pointermove', { clientY: 146, altKey: true });
  runFrames();
  const mid = mx[1].vol;
  t.fire(fader, 'pointermove', { clientY: 146, altKey: true, shiftKey: true });
  t.fire(fader, 'pointerup');
  assert.equal(mx[1].vol, mid, 'pressing Shift alone moves nothing');
});

test('wheel and keys on a fader are undoable, one step per burst', () => {
  const t = setup();
  t.win.show();
  const { store } = t;
  const wrap = t.q(t.strip(1), 'mx-fader-wrap');
  const fader = t.q(t.strip(1), 'mx-fader');
  t.fire(wrap, 'wheel', { deltaY: -100 });
  t.fire(wrap, 'wheel', { deltaY: -100 });
  assert.ok(Math.abs(store.project.mixer[1].vol - 0.84) < 1e-9);
  assert.equal(store.undoStack.length, 1, 'the wheel was not undoable before');
  store.undo();
  assert.equal(store.project.mixer[1].vol, 0.8);
  store.project.mixer[2].vol = 0;
  const f2 = t.q(t.strip(2), 'mx-fader');
  t.fire(f2, 'keydown', { key: 'Home' });
  assert.equal(store.undoStack.length, 0, 'a key at an end stop changes nothing');
  t.fire(fader, 'keydown', { key: 'PageUp' });
  assert.equal(store.undoStack.length, 1);
  assert.ok(Math.abs(store.project.mixer[1].vol - 0.85) < 1e-9);
});

test('pan: a click on the knob leaves no undo step, a drag leaves one', () => {
  const t = setup();
  t.win.show();
  const knob = t.q(t.strip(1), 'knob');
  t.fire(knob, 'pointerdown', { clientY: 100 });
  t.fire(knob, 'pointerup');
  assert.equal(t.store.undoStack.length, 0);
  t.fire(knob, 'pointerdown', { clientY: 100 });
  t.fire(knob, 'pointermove', { clientY: 80 });
  t.fire(knob, 'pointermove', { clientY: 60 });
  t.fire(knob, 'pointerup');
  assert.ok(t.store.project.mixer[1].pan > 0);
  assert.equal(t.store.undoStack.length, 1);
});

test('mute switches the group, Alt only the track', () => {
  const t = setup();
  t.win.show();
  const mx = t.store.project.mixer;
  mx[1].group = 4; mx[2].group = 4;
  t.store.emit('mixer');
  t.fire(t.q(t.strip(2), 'mute'), 'click');
  assert.ok(mx[1].mute && mx[2].mute && !mx[3].mute);
  assert.ok(t.strip(1).classList.contains('muted') && t.q(t.strip(1), 'mute').classList.contains('on'));
  t.fire(t.q(t.strip(2), 'solo'), 'click', { altKey: true });
  assert.ok(mx[2].solo && !mx[1].solo);
});

test('routing: inserts fed by channels, sends or audio clips are lit; the rest are not', () => {
  const t = setup();
  t.win.show();
  runIdle();
  const { store } = t;
  t.q(t.body, 'mx-scroll').layoutWidth = 2400;
  t.win.emit('resize');
  const lit = () => t.strips().filter((s) => s.classList.contains('routed')).map((s) => Number(s.dataset.track)).sort((a, b) => a - b);
  assert.deepEqual(lit(), [0, 1, 2, 3, 4], 'the default kit');
  store.project.mixer[1].sends = { 20: 0.8 }; // a reverb bus
  store.emit('mixer');
  assert.ok(lit().includes(20), 'a bus fed only by a send');
  store.project.playlist.tracks[3].mixer = 30;
  store.project.playlist.clips.push({ id: 99, type: 'audio', track: 3, start: 0, len: 16 });
  store.emit('playlist');
  assert.ok(!lit().includes(30), 'playlist edits are picked up once a frame');
  runFrames();
  assert.ok(lit().includes(30), 'an insert an audio track plays into');
  store.project.channels[0].mixer = 0;
  store.emit('channels');
  runFrames();
  assert.ok(!lit().includes(1) && !lit().includes(20), 'unrouting the channel darkens the insert and its bus');
});

test('meters: cached layers, no redraw when nothing moves, nothing drawn off screen or hidden', () => {
  const t = setup();
  t.win.show();
  runIdle();
  runFrames(); // sizes the canvases
  const io = pending.intersection.at(-1);
  io.report((el) => Number(el.dataset.track) <= 12);
  t.levels.set(1, [0.5, 0.4]);
  t.levels.set(2, [0.2, 0.3]);
  t.mixer.update();
  resetCounters();
  t.reads.length = 0;
  t.levels.set(1, [0.6, 0.5]);
  t.mixer.update();
  assert.equal(counters.gradients, 0, 'no gradients per frame (they are drawn once into shared layers)');
  assert.ok(counters.fillRect <= 4 * 3, `no scanlines per frame (${counters.fillRect} fills)`);
  assert.ok(counters.drawImage > 0 && counters.drawImage <= 3 * 5, `a few blits (${counters.drawImage})`);
  assert.ok(!t.reads.includes(5), 'unrouted tracks are not read');
  // silence: the bars fall, then the drawing stops
  t.levels.clear();
  for (let k = 0; k < 400; k++) t.mixer.update();
  resetCounters();
  t.mixer.update();
  assert.equal(counters.drawImage + counters.fillRect, 0, 'an idle mixer draws nothing');
  // off screen: no drawing, levels read every other frame so clips still latch
  io.report((el) => Number(el.dataset.track) > 50);
  t.mixer.update(); // the strips scrolled into view draw once
  t.levels.set(1, [1.5, 0.2]);
  resetCounters();
  t.reads.length = 0;
  t.mixer.update(); t.mixer.update();
  assert.equal(counters.drawImage, 0, 'the quiet strips in view stay as they are, the loud one is out of view');
  assert.equal(t.reads.filter((i) => i === 1).length, 1, 'out of view: read every other frame');
  io.report(() => true);
  t.levels.clear();
  resetCounters();
  t.mixer.update();
  assert.ok(counters.fillRect > 0, 'back in view, it is redrawn with the clip it latched');
  t.win.hide();
  resetCounters();
  t.reads.length = 0;
  t.mixer.update();
  assert.equal(counters.drawImage + t.reads.length, 0, 'a hidden mixer costs nothing');
});

test('FX panel: the LED tells everyone, send levels update in place, undo rebuilds it', () => {
  const t = setup();
  t.win.show();
  const { store, body } = t;
  store.project.selected.mixer = 1;
  store.project.mixer[1].fx[0] = { type: 'reverb', params: {}, on: true };
  store.project.mixer[1].sends = { 5: 0.8 };
  store.emit('mixer');
  store.emit('mixerSelection');
  const panel = body.find((el) => el.classList.contains('mx-fx'));
  const led = panel.find((el) => el.classList.contains('led'));
  const before = t.emits();
  t.fire(led, 'click');
  assert.equal(store.project.mixer[1].fx[0].on, false);
  assert.ok(t.emits() > before, 'the effect window hears the bypass');
  const sendKnob = () => panel.find((el) => el.classList.contains('mx-sends')).find((el) => el.classList.contains('knob'));
  const knob = sendKnob();
  store.project.mixer[1].sends[5] = 0.3;
  store.emit('mixer');
  assert.equal(sendKnob(), knob, 'a level change keeps the panel (and a knob being dragged)');
  assert.equal(knob.value, 0.3);
  store.undo(); // back to the LED on
  assert.ok(panel.find((el) => el.classList.contains('led')).classList.contains('on'));
});

test('a knob checkpoints only at the first real change, including after a missed pointer-up', async () => {
  const { createKnob } = await import('../src/ui/knob.js');
  const starts = [];
  const knob = createKnob({ value: 1, onStart: () => starts.push(knob.value) });
  const fire = (type, clientY) => knob.dispatchEvent(new FakeEvent(type, { clientY }));
  fire('pointerdown', 100);
  fire('pointerup', 100);
  fire('dblclick');
  fire('pointerdown', 100);
  fire('pointermove', 95); // already at maximum
  assert.deepEqual(starts, []);
  fire('pointermove', 120);
  fire('pointermove', 130);
  assert.deepEqual(starts, [1]);
  const last = knob.value;
  assert.ok(last < 1);
  fire('lostpointercapture', 130);
  fire('pointermove', 170);
  assert.equal(knob.value, last);
  fire('pointerdown', 170);
  fire('pointermove', 180);
  fire('pointerup', 180);
  assert.deepEqual(starts, [1, last]);
});

test('temporary mixer selections and saved groups move each fader exactly once', () => {
  const t = setup();
  t.win.show();
  const m = t.store.project.mixer;
  m[1].group = m[2].group = m[3].group = 2;
  t.fire(t.q(t.strip(1), 'mx-name'), 'click');
  for (const i of [2, 4]) t.fire(t.q(t.strip(i), 'mx-name'), 'click', { ctrlKey: true });
  const fader = t.q(t.strip(2), 'mx-fader');
  t.fire(fader, 'keydown', { key: 'ArrowDown' });
  assert.deepEqual(m.slice(1, 6).map((x) => x.vol), [0.79, 0.79, 0.79, 0.79, 0.8]);
  t.fire(fader, 'keydown', { key: 'ArrowUp', altKey: true });
  assert.deepEqual(m.slice(1, 5).map((x) => x.vol), [0.79, 0.8, 0.79, 0.79]);
  t.fire(fader, 'keydown', { key: 'ArrowUp' });
  assert.ok(Math.abs(m[3].vol - 0.8) < 1e-10);
});

test('peak readouts latch independently of the falling meter and follow strip order', () => {
  const t = setup();
  t.win.show();
  runIdle(); runFrames();
  pending.intersection.at(-1).report(() => true);
  const readout = (i) => t.q(t.strip(i), 'mx-peak');
  t.levels.set(1, [0.2, 1.5]);
  t.mixer.update();
  t.levels.clear();
  for (let n = 0; n < 100; n++) t.mixer.update();
  assert.equal(readout(1).textContent, '+3.5');
  assert.ok(readout(1).classList.contains('hot'));
  const name = t.q(t.strip(1), 'mx-name');
  t.fire(name, 'click');
  t.fire(name, 'keydown', { key: 'ArrowRight', altKey: true });
  assert.equal(readout(2).textContent, '+3.5');
  assert.equal(readout(1).textContent, '−∞');
  t.store.undo();
  assert.equal(readout(1).textContent, '+3.5');
  t.fire(t.q(t.body, 'mx-reset-peaks'), 'click');
  assert.equal(readout(1).textContent, '−∞');
  assert.equal(t.store.undoStack.length, 0);
});
