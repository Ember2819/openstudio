import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, call, callFails } from './agent-fixture.mjs';
import { link, linkFor, handleCC } from '../src/controllers.js';
import { groupClips } from '../src/playlistops.js';

test('auto-routing and project summaries count sends, key inputs, custom tracks, automation and CC links', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  p.mixer[1].sends[5] = 0.8;
  p.mixer[1].fx[0] = { type: 'sidechain', params: { source: 6 }, on: true };
  p.mixer[7].master = false;
  p.mixer[8].mute = true;
  p.mixer[9].group = 1;
  p.mixer[10].name = 'Vocals';
  p.mixer[11].pan = 0.3;
  p.mixer[12].vol = 0;
  p.mixer[13].bus = 'reverb';
  p.mixer[14].color = '#fff000';
  s.addAutomation({ name: 'Fade', target: { kind: 'mixer', track: 15, param: 'vol' }, value: 0 });
  link(s, 1, -1, { kind: 'mixer', track: 16, param: 'pan' });
  p.playlist.tracks[0].mixer = 17;
  assert.equal(s.freeMixerTrack(), 18);
  const { mixer } = await call(app, 'get_project');
  assert.deepEqual(mixer.map((m) => m.track), Array.from({ length: 18 }, (_, i) => i));
  assert.deepEqual(mixer[1].keyInputs, [{ source: 6, slot: 0, type: 'sidechain' }]);
  assert.match(await callFails(app, 'set_effect', { track: 1, slot: 0, params: { source: 6.5 } }), /integer mixer track/);
  assert.deepEqual(mixer[5].receives, [{ from: 1, level: 0.8 }]);
  assert.deepEqual(mixer[17].playlistTracks, [0]);
  await call(app, 'manage_channel', { channel: 1, action: 'route_to_free_mixer' });
  assert.equal(s.channel(1).mixer, 18);
});

async function setupFx(app) {
  const target = { kind: 'fx', track: 1, slot: 0, key: 'mix' };
  await call(app, 'set_effect', { track: 1, slot: 0, type: 'delay' });
  await call(app, 'create_automation', { target });
  link(app.store, 15, -1, target);
}

test('resetting the mixer restores direct output, clears unused groups and removes controls for deleted effects', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  Object.assign(p.mixer[1], { group: 2, master: false, sends: { 2: 0.8 }, name: 'Lead' });
  p.mixer[2].bus = 'delay';
  await setupFx(app);
  const before = s.snapshot();
  await call(app, 'reset_mixer');
  assert.equal(p.mixer[1].master, undefined);
  assert.equal(p.mixer[1].group, undefined);
  assert.equal(p.mixer[1].name, 'Lead');
  assert.deepEqual(p.mixer[1].sends, {});
  assert.equal(p.mixer[2].bus, undefined);
  assert.equal(p.automations.length + p.controllerLinks.length + p.playlist.clips.length, 0);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('replacing an effect never turns old controls into automation of a different effect', async () => {
  const app = makeApp();
  await setupFx(app);
  const s = app.store, p = s.project;
  await call(app, 'set_effect', { track: 1, slot: 0, params: { time: 150 } });
  assert.equal(p.controllerLinks.length, 1);
  const before = s.snapshot();
  await call(app, 'set_effect', { track: 1, slot: 0, type: 'reverb' });
  assert.equal(p.automations.length + p.controllerLinks.length + p.playlist.clips.length, 0);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('deleting a channel removes only its controls and clips, including any resulting singleton groups', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  const target = { kind: 'channel', id: 1, param: 'vol' };
  await call(app, 'create_automation', { target });
  await call(app, 'create_automation', { target: { ...target, id: 2 } });
  link(s, 6, 0, target);
  groupClips(s, p.playlist.clips);
  const before = s.snapshot();
  s.removeChannel(1);
  assert.deepEqual(p.automations.map((a) => a.target.id), [2]);
  assert.equal(p.playlist.clips.length, 1);
  assert.equal(p.playlist.clips[0].group, undefined);
  assert.equal(p.controllerLinks.length, 0);
  s.undo();
  assert.equal(s.snapshot(), before);
});

test('controller identity is independent of saved field order and gesture history stops at undo', () => {
  const app = makeApp();
  const s = app.store;
  app.controllers = {};
  const first = link(s, 7, -1, { track: 1, kind: 'mixer', param: 'vol' });
  assert.equal(linkFor(s, { kind: 'mixer', track: 1, param: 'vol' }), first);
  handleCC(app, 0, 7, 20);
  s.undo();
  handleCC(app, 0, 7, 30);
  assert.ok(s.undo());
  assert.equal(s.project.mixer[1].vol, 0.8);
});

test('stale MIDI links never dirty the project or consume controllers', () => {
  const app = makeApp();
  const s = app.store;
  link(s, 7, -1, { kind: 'channel', id: 1, param: 'mystery' });
  assert.equal(handleCC(app, 0, 7, 20), false);
  assert.equal(s.dirty, false);
  assert.equal(s.channel(1).mystery, undefined);
});

test('track bypass is independent of the slot switches and decibel values round-trip through MCP', async () => {
  const app = makeApp();
  const effects = [{ type: 'delay', on: false }, { type: 'compressor', wet: 0.43 }];
  for (const fx of effects) await call(app, 'set_effect', { ...fx, track: 8 });
  await call(app, 'set_send', { from: 8, to: 11, levelDb: -13.45 });
  await call(app, 'update_mixer_track', { track: 8, volDb: 2.6, bypass: true });
  app.store.load(app.store.serialize());
  const info = await call(app, 'get_mixer_track', { track: 8 });
  assert.equal(info.volDb, 2.6);
  assert.equal(info.sends[0].levelDb, -13.45);
  assert.equal(info.bypass, true);
  const next = await call(app, 'update_mixer_track', { track: 8, bypass: false });
  assert.deepEqual(next.effects.map(({ on, wet }) => [on, wet]), [[false, 1], [true, 0.43]]);
  assert.equal(next.bypass, false);
  assert.match(await callFails(app, 'update_mixer_track', { track: 8, vol: 0.3, volDb: -4 }), /volDb/);
  assert.match(await callFails(app, 'set_send', { from: 8, to: 9, level: null, levelDb: -12 }), /levelDb/);
  assert.match(await callFails(app, 'update_mixer_track', { track: 0, solo: true }), /master/);
});

test('slot blend and send automation follow moves and retire with their own target only', async () => {
  const app = makeApp();
  const s = app.store, p = s.project;
  const send = { kind: 'send', track: 2, to: 7 };
  const wet = { kind: 'slotMix', track: 2, slot: 0 };
  for (const target of [send, wet]) assert.match(await callFails(app, 'create_automation', { target }), /does not exist/);
  await call(app, 'set_effect', { track: 2, type: 'delay', wet: 0.27 });
  await call(app, 'set_send', { from: 2, to: 7, level: 0.38 });
  for (const [i, target] of [send, wet].entries()) {
    const curve = await call(app, 'create_automation', { target });
    assert.equal(curve.points[0].value, i ? 0.27 : 0.38);
    link(s, 15 + i, -1, target);
  }
  await call(app, 'move_effect', { track: 2, slot: 0, direction: 'down' });
  assert.equal(p.automations[1].target.slot, 1);
  assert.equal(p.controllerLinks[1].target.slot, 1);
  const before = s.snapshot();
  await call(app, 'set_send', { from: 2, to: 7, level: null });
  assert.equal(p.playlist.clips.length, 1);
  assert.deepEqual(p.automations.map((o) => o.target), [{ ...wet, slot: 1 }]);
  await call(app, 'set_effect', { track: 2, slot: 1, type: null });
  assert.equal(p.automations.length + p.controllerLinks.length + p.playlist.clips.length, 0);
  s.undo(); s.undo();
  assert.equal(s.snapshot(), before);
  s.resetMixer(2);
  assert.equal(s.project.automations.length + s.project.controllerLinks.length + s.project.playlist.clips.length, 0);
});

test('Auto Mix cannot remove send automation or replace a slot with a custom blend', async () => {
  const app = makeApp();
  const p = app.store.project;
  const { plan } = await call(app, 'auto_mix', { calibrate: false });
  const to = plan.buses.reverb;
  const target = { kind: 'send', track: 2, to };
  const level = p.mixer[2].sends[to];
  await call(app, 'create_automation', { target });
  await call(app, 'set_effect', { track: 2, slot: 0, wet: 0.2 });
  p.channels[1].role = 'kick';
  await call(app, 'auto_mix', { calibrate: false });
  assert.equal(p.mixer[2].sends[to], level);
  assert.equal(p.mixer[2].fx[0].type, 'filter');
  assert.equal(p.mixer[2].fx[0].wet, 0.2);
});
