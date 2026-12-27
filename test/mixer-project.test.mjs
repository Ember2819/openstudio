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
