import test from 'node:test';
import assert from 'node:assert/strict';
import { sliceClip } from '../src/clipedit.js';
import { Store } from '../src/state.js';
import { Transport } from '../src/audio/transport.js';
import { Engine } from '../src/audio/engine.js';
import { channelEvents } from '../src/timeline.js';
import { valueToNorm } from '../src/automation.js';

function fixture() {
  const store = new Store();
  store.project.mode = 'song';
  store.project.bpm = 120;
  const sampleId = store.addSample('Recording', new ArrayBuffer(4), { duration: 10 });
  const audio = store.addClip({ type: 'audio', sampleId, track: 1, start: 0, len: 32 });
  const channel = store.project.channels[0];
  store.addNote(store.currentPattern, channel.id, { p: 60, s: 0, l: 4, v: 0.8 });
  const part = store.addClip({ pat: store.currentPattern.id, track: 0, start: 0, len: 32 });
  const track = store.project.playlist.tracks;
  const voices = new Set(), scheduled = [], stopped = [];
  const makeVoice = (t0, duration, data) => {
    const v = { t0, end: t0 + duration, ...data,
      out: { gain: { cancelScheduledValues() {}, setValueAtTime() {}, setTargetAtTime() {} } },
      nodes: [{ stop(t) { stopped.push([v, t]); } }],
    };
    voices.add(v);
    scheduled.push(v);
    return v;
  };
  const engine = {
    ctx: { currentTime: 0, state: 'running' }, voices, ensure() {}, killAll() { voices.clear(); },
    cutPlaylist: Engine.prototype.cutPlaylist, cutAudio: Engine.prototype.cutAudio,
    playAudio(buffer, mixer, time, into, length, gain) { return makeVoice(time, length, { audio: true, into, mixer, gain }); },
    playNote(ch, pitch, velocity, time, length) { return makeVoice(time, length, { pitch, channelId: ch.id, cutoff: ch.params.cutoff }); },
  };
  const t = new Transport(store, engine);
  return { store, engine, channel, t, track, part, audio, scheduled, stopped };
}

test('mute, solo and route changes affect only the intended voices, never the live input', (ctx) => {
  const { store, engine, channel, t, track, audio, part, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  t.play();
  const keyboard = engine.playNote(channel, 65, 1, 0, 5);
  assert.deepEqual(scheduled.map((v) => v.clipId), [audio.id, part.id, undefined]);
  engine.ctx.currentTime = 0.1;
  track[1].name = 'Take';
  store.emit('playlist');
  assert.equal(stopped.length, 0);
  track[0].solo = true;
  store.emit('playlist');
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0][0].clipId, audio.id);
  assert.ok(engine.voices.has(keyboard));
  assert.equal(scheduled.length, 3);
  track[0].solo = false;
  store.emit('playlist');
  assert.ok(Math.abs(scheduled.at(-1).into - 0.05) < 1e-9, 'unmute resumes at the current source position');
  assert.equal(scheduled.at(-1).t0, 0.1);
  assert.equal(scheduled.at(-1).clipId, audio.id);
  track[1].mixer = 3;
  store.emit('playlist');
  assert.equal(scheduled.at(-1).mixer, 3);
  assert.equal(scheduled.length, 5);
  track[0].mute = true;
  store.emit('playlist');
  assert.equal(stopped.at(-1)[0].clipId, part.id);
  assert.equal(scheduled.length, 5);
  assert.ok(engine.voices.has(keyboard));
  assert.equal(t.position(), 0.4);
});

test('unmuting across a queued short loop starts one source per pass and cuts each at the next wrap', (ctx) => {
  const { store, t, track, audio, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  track[1].mute = true;
  store.project.loop = { start: 0.25, end: 0.5 };
  t.setLoop(true);
  t.seek(0.25);
  t.play();
  assert.ok(t.queue.length > 1);
  track[1].mute = false;
  store.emit('playlist');
  const voices = scheduled.filter((v) => v.clipId === audio.id);
  assert.deepEqual(voices.map((v) => v.t0), t.queue.map((q) => q.time));
  assert.ok(voices.every((v) => v.into === 0.03125));
  const cuts = stopped.filter(([v]) => v.clipId === audio.id);
  assert.deepEqual(cuts.map(([, t]) => t), voices.slice(1).map((v) => v.t0 + 0.01));
  track[1].mute = true;
  store.emit('playlist');
  assert.equal(stopped.filter(([v, end]) => v.clipId === audio.id && end === 0.01).length, voices.length,
    'an immediate mute also cancels still-pending sources that already have a later cut scheduled');
});

test('decoding a sample late, then changing its offset or undoing, never restarts an unrelated clip', (ctx) => {
  const { store, engine, t, audio, scheduled } = fixture();
  ctx.after(() => t.stop());
  const id = store.addSample('Late', new ArrayBuffer(4));
  const second = store.addClip({ type: 'audio', sampleId: id, track: 2, start: 0, len: 16 });
  t.play();
  engine.ctx.currentTime = 0.075;
  store.samples.get(id).buffer = { duration: 2 };
  store.emit('sampleReady', id);
  assert.equal(scheduled.at(-1).clipId, second.id);
  store.checkpoint();
  second.offset = 4;
  store.emit('playlist');
  assert.ok(Math.abs(scheduled.at(-1).into - 0.525) < 1e-9);
  store.undo();
  assert.ok(Math.abs(scheduled.at(-1).into - 0.025) < 1e-9);
  assert.equal(scheduled.filter((v) => v.clipId === audio.id).length, 1);
  assert.equal(scheduled.filter((v) => v.clipId === second.id).length, 3);
});

test('solo isolates note events but leaves separate unmuted tempo lanes running', (ctx) => {
  const { store, t, track, channel, audio, scheduled } = fixture();
  ctx.after(() => t.stop());
  const target = { kind: 'tempo' };
  const auto = store.addAutomation({ name: 'Tempo', target, value: valueToNorm(store, target, 60), len: 8 });
  store.addClip({ type: 'auto', track: 4, start: 0, len: 8, autoId: auto.id });
  track[1].solo = true;
  t.play();
  assert.equal(t.currentBpm(), 60);
  assert.deepEqual(scheduled.map((v) => v.clipId), [audio.id]);
  assert.equal([...channelEvents(store, channel, true, new Map())].length, 0);
  track[0].solo = true;
  assert.equal([...channelEvents(store, channel, true, new Map())].length, 2);
  track[0].mute = true;
  assert.equal([...channelEvents(store, channel, true, new Map())].length, 0);
});

test('an in-place audio cut does not restart a voice, but muting or editing either piece takes effect', (ctx) => {
  const { store, engine, t, audio, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  t.play();
  engine.ctx.currentTime = 0.05;
  const pieces = () => scheduled.filter((v) => v.audio);
  const initial = pieces()[0];
  const right = sliceClip(store, audio, 11.25);
  store.emit('playlist');
  assert.deepEqual(pieces(), [initial]);
  assert.equal(stopped.length, 0);
  right.mute = true;
  store.emit('playlist');
  assert.equal(stopped.length, 1);
  assert.equal(pieces().length, 2);
  assert.ok(pieces()[1].end < initial.t0 + 1.5);
  right.mute = false;
  store.emit('playlist');
  assert.equal(pieces().length, 3);
  assert.ok(pieces().at(-1).end > initial.t0 + 3.9);
  audio.fadeIn = 6;
  store.emit('playlist');
  const count = pieces().length;
  audio.fadeInCurve = 'smooth';
  store.emit('playlist');
  assert.equal(pieces().length, count + 1);
});

test('the transport timestamps playback only after the first cold stretch is ready', (ctx) => {
  const { t, audio, engine, scheduled, store } = fixture();
  ctx.after(() => t.stop());
  audio.stretch = { mode: 'stretch', bpm: 160 };
  const later = store.addClip({ type: 'audio', sampleId: audio.sampleId, track: 1, start: 96, len: 32, reverse: true });
  const preparations = [];
  engine.prepareAudio = ({ sourceOffset }) => {
    preparations.push(sourceOffset);
    engine.ctx.currentTime += 0.39;
  };
  t.play();
  assert.equal(preparations.length, 1);
  assert.equal(t.queue[0].time, engine.ctx.currentTime + 0.05);
  assert.equal(scheduled[0].t0, t.queue[0].time);
  t.seek(later.start + 2.5);
  assert.equal(preparations.length, 2);
  assert.equal(t.nextTime, engine.ctx.currentTime + 0.03);
});

test('moving a pattern while playing replaces only its pending notes, including across undo', (ctx) => {
  const { store, t, engine, part, channel, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  store.addNote(store.currentPattern, channel.id, { p: 62, s: 0.5, l: 2, v: 0.6 });
  const other = store.addClip({ ...part, track: 4 });
  t.play();
  const hit = (id) => scheduled.filter((v) => v.clipId === id);
  const keys = engine.playNote(channel, 72, 1, 0.07, 3);
  engine.ctx.currentTime = 0.08;
  assert.deepEqual(hit(part.id).map((v) => v.pitch), [60, 62]);
  const live = [hit(other.id)[0], hit(other.id)[1], scheduled[0], keys];
  store.checkpoint();
  part.start = 0.5;
  store.emit('playlist');
  assert.deepEqual(stopped.map(([v]) => v.pitch), [60, 62]);
  assert.equal(hit(part.id).length, 3);
  assert.equal(hit(part.id)[2].pitch, 60);
  assert.equal(hit(part.id)[2].t0, 0.1125);
  store.undo();
  assert.equal(hit(part.id).length, 4);
  assert.equal(hit(part.id)[3].pitch, 62);
  assert.equal(hit(part.id)[3].t0, 0.1125);
  assert.equal(hit(other.id).length, 2);
  assert.ok(live.every((v) => engine.voices.has(v)));
});

test('replacing, muting and unmuting a pattern refill the current scheduling window just once', (ctx) => {
  const { store, t, engine, part, channel, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  const pat = store.addPattern();
  store.addNote(pat, channel.id, { p: 71, s: 0.5, l: 1, v: 0.75 });
  t.play();
  engine.ctx.currentTime = 0.0625;
  part.pat = pat.id;
  store.emit('playlist');
  assert.equal(scheduled.at(-1).pitch, 71);
  assert.equal(stopped.at(-1)[0].pitch, 60);
  part.mute = true;
  store.emit('playlist');
  assert.equal(stopped.at(-1)[0].pitch, 71);
  part.mute = false;
  store.emit('playlist');
  store.emit('playlist');
  assert.equal(scheduled.filter((v) => v.pitch === 71).length, 2);
  assert.equal(scheduled.at(-1).t0, 0.1125);
  assert.equal(scheduled.filter((v) => v.audio).length, 1);
});

test('trimming a future edge or splitting a pattern cannot choke a sustained note in the unchanged part', (ctx) => {
  const { store, t, engine, part, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  t.play();
  engine.ctx.currentTime = 0.08;
  part.len = 8;
  store.emit('playlist');
  sliceClip(store, part, 4);
  store.emit('playlist');
  assert.equal(stopped.length, 0);
  assert.equal(scheduled.length, 2);
});

test('unmuting in a queued loop schedules each future fractional onset without repeating the past', (ctx) => {
  const { store, t, engine, channel, part, scheduled } = fixture();
  ctx.after(() => t.stop());
  store.addNote(store.currentPattern, channel.id, { p: 66, s: 0.375, l: 0.125, v: 0.7 });
  store.project.loop = { start: 0.25, end: 0.5 };
  t.setLoop(true);
  t.seek(0.25);
  part.mute = true;
  t.play();
  engine.ctx.currentTime = 0.07;
  part.mute = false;
  store.emit('playlist');
  const onsets = t.queue.map((q) => q.time + 0.125 * q.dur).filter((t) => t >= engine.ctx.currentTime);
  assert.ok(onsets.length > 1);
  assert.deepEqual(scheduled.filter((v) => v.clipId === part.id).map((v) => v.t0), onsets);
});

test('a swung onset still ahead of the clock is recovered after its grid span has passed', (ctx) => {
  const { store, t, engine, channel, part, scheduled } = fixture();
  ctx.after(() => t.stop());
  store.project.swing = 1;
  store.addNote(store.currentPattern, channel.id, { p: 66, s: 1.875, l: 0.5, v: 0.7 });
  part.mute = true;
  t.seek(1.8);
  t.play();
  engine.ctx.currentTime = 0.09;
  assert.ok(t.position() > 2);
  part.mute = false;
  store.emit('playlist');
  const hits = scheduled.filter((v) => v.clipId === part.id);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pitch, 66);
  assert.ok(Math.abs(hits[0].t0 - 0.121875) < 1e-9);
});

test('muting an automation lane cancels its future writes and restores the fader; unmuting chases the current level', (ctx) => {
  const { store, t, engine, track, scheduled } = fixture();
  ctx.after(() => t.stop());
  const changes = [];
  const pan = {
    setValueAtTime(v, t) { changes.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { changes.push(['ramp', v, t]); },
    cancelScheduledValues(t) { changes.push(['reset', t]); },
  };
  engine.track = () => ({ pan: { pan } });
  engine.levels = new WeakMap([[pan, 0.1]]);
  engine.resetAutomation = Engine.prototype.resetAutomation;
  const target = { kind: 'mixer', track: 1, param: 'pan' };
  const lane = store.addAutomation({ name: 'Pan', target, value: 0, len: 1 });
  lane.points[1].y = 1;
  store.addClip({ type: 'auto', track: 3, start: 0, len: 1, autoId: lane.id });
  t.play();
  const voices = scheduled.length, count = changes.length;
  engine.ctx.currentTime = 0.1125; // halfway through the first step
  track[3].name = 'Movement';
  store.emit('playlist');
  assert.equal(changes.length, count, 'renaming a track leaves the active ramp alone');
  track[3].mute = true;
  store.emit('playlist');
  assert.deepEqual(changes.slice(-2), [['reset', 0.1125], ['set', 0.1, 0.1125]]);
  track[3].mute = false;
  store.emit('playlist');
  assert.deepEqual(changes.slice(-3, -1), [['set', 0, 0.1125], ['ramp', 1, 0.175]]);
  store.checkpoint();
  lane.points[1].y = 0.25;
  store.emit('playlist');
  assert.equal(changes.at(-1)[1], -0.5);
  store.undo();
  assert.equal(changes.at(-1)[1], 1);
  assert.equal(scheduled.length, voices, 'a fader edit cannot restart audio or notes');
});

test('instrument automation edits affect queued notes on that instrument without killing a held sound', (ctx) => {
  const { store, t, engine, channel, part, scheduled, stopped } = fixture();
  ctx.after(() => t.stop());
  store.addNote(store.currentPattern, channel.id, { p: 62, s: 0.5, l: 2, v: 0.6 });
  const other = store.project.channels[1];
  store.addNote(store.currentPattern, other.id, { p: 74, s: 0.5, l: 2, v: 0.6 });
  const target = { kind: 'chparam', id: channel.id, key: 'cutoff' };
  const lane = store.addAutomation({ name: 'Filter', target, value: 0, len: 2 });
  store.addClip({ type: 'auto', track: 3, start: 0, len: 2, autoId: lane.id });
  t.play();
  engine.ctx.currentTime = 0.075;
  const first = scheduled.find((v) => v.pitch === 60);
  const old = scheduled.find((v) => v.pitch === 62);
  lane.points[0].y = lane.points[1].y = 1;
  store.emit('playlist');
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0][0], old);
  assert.equal(scheduled.at(-1).clipId, part.id);
  assert.equal(scheduled.at(-1).pitch, 62);
  assert.ok(scheduled.at(-1).cutoff > old.cutoff);
  assert.equal(scheduled.at(-1).t0, old.t0);
  assert.ok(engine.voices.has(first));
  assert.equal(scheduled.filter((v) => v.channelId === other.id).length, 1);
});
