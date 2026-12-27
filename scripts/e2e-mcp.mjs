#!/usr/bin/env node
// End-to-end test of the MCP server: launches the real app (headless via xvfb when there is no display),
// connects with the official MCP client over HTTP and drives a small production through the tools.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js/index-native.min.js';
import { buildFlp, ev, item, utf16, withEvents } from '../test/flp-fixture.mjs';
import { buildDebugApp, launcher, root } from './app.mjs';

const app = buildDebugApp();

const work = mkdtempSync(join(tmpdir(), 'openstudio-mcp-'));
const samples = join(work, 'Samples');
const kitDir = join(samples, 'Dry kit');
mkdirSync(kitDir, { recursive: true });
mkdirSync(join(work, 'profile'), { recursive: true });
writeFileSync(join(work, 'profile', 'library.json'), JSON.stringify({ folders: [samples] }));
const [cmd, args] = launcher(app, [`--user-data-dir=${join(work, 'profile')}`, '--mcp-port=0']);
// a process group of its own: xvfb-run does not pass signals on to the app
const child = spawn(cmd, args, { cwd: root, detached: process.platform !== 'win32' });
function stop(signal) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch { /* process group already exited */ }
}

// Include startup failures and interrupted runners in teardown. A detached
// Xvfb, WebView and MCP server otherwise outlive the test process.
const exited = new Promise((resolve) => child.once('close', resolve));
let stopping;
function shutdown() {
  return stopping ??= (async () => {
    stop('SIGTERM');
    const grace = new Promise((resolve) => setTimeout(resolve, 3000).unref());
    await Promise.race([exited, grace]);
    stop('SIGKILL');
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  })();
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.once(signal, () => shutdown().finally(() => process.exit(code)));
}

// Keep the last application messages after startup as well. Otherwise a
// disconnected desktop process looks like an unexplained client fetch error.
let appLog = '';
function serverUrl() {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const timer = setTimeout(() => reject(new Error(`The app did not start the MCP server:\n${appLog}`)), 60000);
    const remember = (d) => { appLog = (appLog + d).slice(-3000); };
    child.stderr.on('data', remember);
    child.stdout.on('data', (d) => {
      remember(d);
      if (stdout === null) return;
      // A pipe may deliver a URL split across reads, including mid-port.
      stdout += d;
      const m = /\[mcp\] listening on (\S+)\s/.exec(stdout);
      if (m) { stdout = null; clearTimeout(timer); resolve(m[1]); }
      else stdout = stdout.slice(-2000);
    });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`The app exited early (${signal ?? code}):\n${appLog}`));
    });
  });
}

const results = [];
const ok = (name, cond, extra = '') => { results.push(cond); console.log(`${cond ? 'ok' : 'FAIL'} ${name}${cond ? '' : ` ${extra}`}`); };

const client = new Client({ name: 'openstudio-e2e', version: '1.0.0' });
let failed = true;
try {
  const url = await serverUrl();
  // Exercise modern per-request metadata against the same live endpoint as
  // the handshake-based SDK client below.
  async function modern(method, params = {}) {
    const version = '2026-07-28';
    const headers = {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': version, 'mcp-method': method,
      ...(params.name || params.uri ? { 'mcp-name': params.name ?? params.uri } : {}),
    };
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientInfo': { name: 'openstudio-e2e', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    const res = await fetch(url, { method: 'POST', headers, signal: AbortSignal.timeout(45000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 'discover-test', method, params: { ...params, _meta } }) });
    const body = await res.json();
    if (!res.ok || body.error) throw new Error('MCP ' + method + ' failed: ' + JSON.stringify(body.error));
    return body.result;
  }
  const info = await modern('server/discover');
  ok('discovery advertises the server and compatible versions', info.supportedVersions.includes('2025-11-25') && info._meta['io.modelcontextprotocol/serverInfo'].name === 'openstudio');
  const initialProject = await modern('tools/call', { name: 'get_project', arguments: {} });
  ok('per-request tool calls return structured project data without initialization', initialProject.resultType === 'complete' && initialProject.structuredContent.patterns.length > 0);

  const summaryUri = 'openstudio://project/summary';
  const modernSummary = await modern('resources/read', { uri: summaryUri });
  const prompt = await modern('prompts/get', { name: 'check_mix', arguments: { scope: 'loop' } });
  ok('modern clients can read the project and choose a review prompt', info.capabilities.resources && info.capabilities.prompts &&
    modernSummary.contents[0].uri === summaryUri && JSON.parse(modernSummary.contents[0].text).revision === initialProject.structuredContent.revision &&
    prompt.messages[0].content.text.includes('scope loop'));

  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const { resources } = await client.listResources();
  const { resourceTemplates } = await client.listResourceTemplates();
  const { prompts } = await client.listPrompts();
  const read = async (suffix) => {
    const uri = 'openstudio://project/' + suffix;
    const { contents } = await client.readResource({ uri });
    if (contents.length !== 1 || contents[0].uri !== uri || contents[0].mimeType !== 'application/json') throw new Error('Unexpected resource ' + uri);
    return JSON.parse(contents[0].text);
  };
  ok('SDK discovery includes five live views and four object templates', resources.length === 5 &&
    resources.some((r) => r.uri === summaryUri) && resourceTemplates.length === 4 &&
    resourceTemplates.some((r) => r.uriTemplate === 'openstudio://project/mixer/{track}'));
  const effectPrompt = await client.getPrompt({ name: 'explain_effect', arguments: { track: '4', slot: '2' } });
  ok('prompts are returned as user messages without executing tools', prompts.length === 3 && effectPrompt.messages[0].role === 'user' &&
    effectPrompt.messages[0].content.text.includes('mixer track 4') && (await read('summary')).revision === initialProject.structuredContent.revision);
  let missing;
  try { await read('patterns/9007199254740991'); } catch (err) { missing = err; }
  ok('a missing object produces a resource error', missing?.code === -32002, missing?.message);
  const run = async (name, a = {}) => {
    // the app allows 5 minutes: a machine without a fast CPU takes a while to render a song
    const res = await client.callTool({ name, arguments: a }, undefined, { timeout: 300000 });
    const text = res.content.find((c) => c.type === 'text')?.text;
    return { res, error: res.isError ? text : null, value: res.isError || !text ? null : JSON.parse(text) };
  };
  const must = async (name, a) => {
    const r = await run(name, a);
    if (r.error) throw new Error(`${name} failed: ${r.error}`);
    return r.value;
  };

  const { tools } = await client.listTools();
  ok('tools are listed', tools.length >= 40 && tools.some((t) => t.name === 'screenshot') && tools.some((t) => t.name === 'render_audio'), `(${tools.length})`);

  // the instrument bank loads asynchronously after start-up
  let catalog = null;
  for (let i = 0; i < 100 && !catalog; i++) {
    const r = await run('list_catalog', { kind: 'instruments', query: 'Grand Piano' });
    catalog = r.value;
    if (!catalog) await new Promise((res) => setTimeout(res, 200));
  }
  ok('instrument bank is available to agents', catalog?.instruments?.[0]?.name === 'Grand Piano');

  const synth = await must('add_channel', { type: 'synth', preset: 'Saw Lead', params: { cutoff: 2750 } });
  const patch = await must('save_preset', { channel: synth.id, name: 'Desktop lead', expectedRevision: (await must('get_project')).revision });
  const saved = await must('list_catalog', { kind: 'synth_presets', source: 'saved', query: patch.name });
  ok('agent presets save to the Browser with all parameters', saved.presets.length === 1 && saved.presets[0].params.cutoff === 2750);
  const duplicate = await run('save_preset', { channel: synth.id, name: patch.name });
  ok('save_preset refuses to overwrite an existing patch', duplicate.error?.includes('saved preset'));
  await must('history', { action: 'undo' });
  const reload = await must('apply_edits', { edits: [{ tool: 'add_channel', arguments: { type: patch.engine, preset: patch.name } }], dryRun: true });
  ok('a saved sound is available to batched edits after project undo', reload.results[0].value.params.cutoff === 2750);

  const beforeBatch = await must('get_project');
  const edits = [
    { tool: 'add_pattern', as: 'part', arguments: { name: 'Batch test' } },
    { tool: 'add_clips', arguments: { clips: [{ type: 'pattern', pattern: { $ref: 'part.id' }, start: 24, track: 499 }] } },
    { tool: 'update_playlist_track', arguments: { track: 499, mixer: 500 } },
  ];
  const preview = await must('apply_edits', { edits, expectedRevision: beforeBatch.revision, dryRun: true });
  ok('preview has no side effects', preview.changed && !preview.applied && (await must('get_project')).revision === beforeBatch.revision);
  const commit = await must('apply_edits', { edits, expectedRevision: preview.revision });
  ok('batch resolves ids and publishes together', commit.applied && (await must('get_project')).playlist.clipCount === 1);
  const lastLane = (await must('get_project', { detail: 'index' })).playlist.tracks.find((row) => row.track === 499);
  ok('the last playlist lane reaches the last insert', lastLane?.mixer === 500 && lastLane.clips === 1);
  const stale = await run('apply_edits', { edits, expectedRevision: preview.revision });
  ok('stale batch rejected', stale.error?.includes('revision'));
  await must('history', { action: 'undo' });
  const reverted = await must('get_project');
  ok('one undo restores the original pattern and clip lists', reverted.patterns.length === beforeBatch.patterns.length && !reverted.playlist.clipCount);

  const routes = [
    { tool: 'route_mixer_tracks', arguments: { from: [1, 2], to: 7, action: 'only' } },
    { tool: 'route_mixer_tracks', arguments: { from: [3], to: 7, action: 'sidechain' } },
    { tool: 'set_effect', arguments: { track: 7, slot: 0, wet: 0.45 } },
    { tool: 'set_send', arguments: { from: 1, to: 7, levelDb: -4 } },
    { tool: 'create_automation', arguments: { target: { kind: 'send', track: 1, to: 7 } } },
    { tool: 'create_automation', arguments: { target: { kind: 'slotMix', track: 7, slot: 0 } } },
    { tool: 'move_mixer_track', arguments: { from: 7, to: 1 } },
  ];
  const wiring = await must('apply_edits', { edits: routes, dryRun: true });
  await must('apply_edits', { edits: routes, expectedRevision: wiring.revision });
  const bus = await must('get_mixer_track', { track: 1 });
  const kick = await must('get_mixer_track', { track: 2 });
  const bindings = (await must('get_project')).automations.map((a) => a.target);
  ok('bus move carries key input, wet amount, faders and both automation targets',
    bus.receives.length === 2 && bus.keyInputs[0].source === 4 && bus.effects[0].wet === 0.45 &&
    !kick.toMaster && kick.sends[0].levelDb === -4 && kick.sends[0].to === 1 &&
    bindings[0].track === 2 && bindings[0].to === 1 && bindings[1].track === 1);
  const feedback = await run('route_mixer_tracks', { from: [5, 1], to: 4, action: 'only' });
  ok('a group route cannot break an existing sidechain', feedback.error?.includes('feedback') && (await must('get_mixer_track', { track: 5 })).toMaster);
  await must('history', { action: 'undo' });
  ok('the whole routing preview commits as a single undo step', !(await must('get_project')).automations.length &&
    (await must('get_mixer_track', { track: 1 })).toMaster);

  const kit = await must('apply_edits', { edits: [
    { tool: 'add_channel', as: 'kit', arguments: { type: 'pads', emptyPads: true } },
    { tool: 'set_pads', arguments: { channel: { $ref: 'kit.id' }, pads: [
      { pad: 'B2', key: 'E3', mixer: 500, spread: true, layers: [{ voice: 'rim' }, { voice: 'kick' }] },
    ] } },
    { tool: 'set_steps', arguments: { channel: { $ref: 'kit.id' }, grid: 'X...x...', pitch: 'E3' } },
  ] });
  const id = kit.results[0].value.id;
  const pad = (await must('get_pads', { channel: id, pad: 'B2' })).pads[0];
  const drumView = await read('pads/' + id);
  ok('the pads resource sees the committed second bank', drumView.pads.length === 32 && drumView.pads[17].mixer === 500 && drumView.pads[17].layers.length === 2);
  const hits = await must('render_audio', { scope: 'pattern', channel: id, tail: 0, range: { start: 0, end: 8 } });
  ok('agent pad edits reach an audible kit with two velocity layers', pad.key === 40 && pad.mixer === 500 &&
    pad.layers[0].max === 64 && pad.layers[1].min === 65 && !hits.silent);
  await must('history', { action: 'undo' });
  ok('undoing a kit setup removes the channel and its pattern notes', (await must('get_project')).counts.channels === reverted.counts.channels);

  // compose a short piece
  await must('set_project', { name: 'MCP demo', bpm: 120, mode: 'song' });
  const piano = await must('add_channel', { type: 'instrument', instrument: 'Grand Piano', mixer: 6 });
  const pattern = (await must('get_project')).patterns[0].id;
  await must('set_notes', { pattern, channel: piano.id, notes: [
    ...['C5', 'E5', 'G5'].map((pitch) => ({ pitch, start: 0, length: 8, velocity: 0.7 })),
    ...['A4', 'C5', 'E5'].map((pitch) => ({ pitch, start: 8, length: 8, velocity: 0.7 })),
  ] });
  await must('set_steps', { channel: 'Kick', grid: 'x...x...x...x...' });
  await must('set_steps', { channel: 'Hat', grid: '..x...x...x...x.' });
  const hats = await must('edit_steps', { channel: 'Hat', from: 2, to: 15, set: { velocity: 0.25, shift: 0.15 }, rampTo: { velocity: 0.7 } });
  const hatNotes = (await must('get_pattern', { pattern, channel: 'Hat' })).channels[0].notes;
  ok('step graph edits retain the spaces in the grid', hats.occupiedSteps === 4 && hatNotes.length === 4 &&
    hatNotes[0].start === 2.15 && hatNotes[0].velocity === 0.25 && hatNotes.at(-1).velocity === 0.7);
  const placed = await must('add_clips', { clips: [{ type: 'pattern', pattern, track: 0, start: 0, length: 64 }] });
  await must('set_effect', { track: 6, type: 'reverb', params: { mix: 0.25 } });
  const curve = await must('create_automation', { target: { kind: 'mixer', track: 6, param: 'vol' }, length: 64, points: [{ step: 0, value: 0.4 }, { step: 64, value: 0.8 }] });

  const views = await Promise.all(['index', 'playlist', 'patterns/' + pattern, 'automation/' + curve.id, 'mixer/6'].map(read));
  ok('independent resource reads agree on the edited revision', views.every((view) => view.revision === curve.revision) &&
    views[0].channels.some((c) => c.id === piano.id) && views[1].clips.some((c) => c.id === placed.added[0].id) &&
    views[2].channels.some((c) => c.notes[0]?.index === 0) && views[3].points.length === 2 && views[4].effects[0].type === 'reverb');

  const curveEdits = [
    { tool: 'edit_automation', as: 'split', arguments: { id: curve.id, action: 'insert', step: 32, expectedPoints: 2 } },
    { tool: 'edit_automation', arguments: { id: curve.id, action: 'set', indices: [{ $ref: 'split.insertedIndex' }], curve: 'wave', cycles: 3 } },
  ];
  const curvePreview = await must('apply_edits', { edits: curveEdits, dryRun: true, expectedRevision: curve.revision });
  ok('automation preview preserves the current point count', !curvePreview.applied && curvePreview.results[1].value.points[1].cycles === 3 &&
    (await must('get_automation', { id: curve.id })).pointCount === 2);
  const appliedCurve = await must('apply_edits', { edits: curveEdits, expectedRevision: curvePreview.revision });
  const part = await must('get_automation', { id: curve.id, from: 32, limit: 1, at: [32, 38.4, 44.8], expectedRevision: appliedCurve.revision });
  ok('automation query samples alternating peaks and keeps source point indices', part.points[0].index === 1 && part.page.nextOffset === 1 &&
    part.samples.every(({ value }, i) => Math.abs(value - (i === 1 ? 0.8 : 0.6)) < 1e-6));
  await must('history', { action: 'undo' });
  ok('undo restores the original automation in one step', (await must('get_automation', { id: curve.id })).pointCount === 2);

  const project = await must('get_project');
  ok('project reflects the edits', project.bpm === 120 && project.name === 'MCP demo' && project.channels.length === 5 && project.playlist.clipCount === 2 && project.unsavedChanges);

  const summary = await must('get_project', { detail: 'summary' });
  const first = await must('get_pattern', { pattern, channel: piano.id, includeIndices: true, limit: 3, expectedRevision: summary.revision });
  const last = await must('get_pattern', { pattern, channel: piano.id, limit: 3, offset: first.page.nextOffset, expectedRevision: first.revision });
  ok('compact views and paged reads agree across requests', !summary.channels && summary.counts.channels === 5 &&
    first.page.total === 6 && first.page.nextOffset === 3 && last.page.nextOffset === null &&
    first.channels[0].notes.every((n) => n.start === 0) && last.channels[0].notes.every((n) => n.start === 8));

  const voice = first.channels[0].notes[1];
  const edited = await must('transform_notes', { op: 'properties', channel: piano.id, pattern,
    filter: { pitch: voice.pitch, at: voice.start }, expectedCount: 1, set: { fine: 1.25, pan: -0.2 } });
  ok('a paged chord voice can be addressed without rewriting the part', edited.changed === 1 &&
    edited.notes[0].fine === 1.25 && edited.notes[0].pan === -0.2 && edited.notes[0].length === voice.length);
  await must('history', { action: 'undo' });

  const picked = await must('set_selection', { pattern, channel: piano.id, rackChannels: ['Kick', piano.id], mixerTracks: [6, 500],
    noteIndices: [voice.index], clipIds: [placed.added[0].id], focus: 'piano' });
  const selectionPage = await must('get_selection', { limit: 1, offset: 1, expectedSelection: picked.selectionRevision });
  ok('editor selections and focus round-trip across requests', picked.activeWindow === 'piano' && picked.notes[0].pitch === voice.pitch &&
    picked.channel === piano.id && picked.rackChannels.length === 2 && picked.mixerTracks.join() === '6,500' &&
    selectionPage.clipIds[0] === placed.added[0].id && selectionPage.page.nextOffset === null);
  const selectedView = await read('selection');
  ok('the selection resource follows current highlights', selectedView.selectionRevision === picked.selectionRevision &&
    selectedView.notes[0].index === voice.index && selectedView.clipIds[0] === placed.added[0].id);
  const rejected = await run('set_selection', { pattern: 'absent', channel: 'Hat', focus: 'playlist' });
  ok('invalid multi-editor request leaves highlights alone', !!rejected.error &&
    (await must('get_selection', { expectedSelection: picked.selectionRevision })).activeWindow === 'piano');
  const selectedNote = await must('transform_notes', { channel: piano.id, op: 'transpose', semitones: 1,
    filter: { selection: picked.selectionRevision }, expectedCount: 1 });
  const expired = await run('edit_clips', { action: 'remove', selection: picked.selectionRevision });
  ok('live note edits reject subsequent writes from the old selection', selectedNote.notes[0].pitch === voice.pitch + 1 &&
    /selection changed/i.test(expired.error) && (await must('get_playlist')).clips.length === 2);
  await must('history', { action: 'undo' });
  await must('show_window', { window: 'piano', visible: false });

  // render and listen (analytically)
  const mix = await must('render_audio', { scope: 'song' });
  ok('rendered mix has signal', !mix.silent && mix.peakDb > -30 && mix.peakDb <= 0.5, JSON.stringify({ peak: mix.peakDb, warnings: mix.warnings }));
  ok('analysis includes timeline and spectrum', mix.timeline.length >= 4 && mix.spectrum?.energyShare && mix.bars === 4);
  const pianoOnly = await must('render_audio', { scope: 'song', channel: piano.id });
  const drumsOnly = await must('render_audio', { scope: 'song', channel: 'Kick' });
  ok('single-channel renders differ', pianoOnly.spectrum.centroidHz > drumsOnly.spectrum.centroidHz, `${pianoOnly.spectrum.centroidHz} vs ${drumsOnly.spectrum.centroidHz}`);
  await must('update_channel', { channel: piano.id, mute: true });
  const muted = await must('render_audio', { scope: 'song' });
  ok('muting a channel changes the render', muted.rmsDb < mix.rmsDb);
  await must('update_channel', { channel: piano.id, mute: false });
  const wav = join(work, 'mix.wav');
  const previewArgs = { scope: 'pattern', path: wav, audioPreview: { startStep: 0.25, seconds: 0.32 } };
  const predicted = await run('render_audio', { ...previewArgs, dryRun: true });
  ok('a dry run estimates preview bytes without attaching audio or writing the file',
    predicted.value?.audioPreview.frames === 14112 && !predicted.res.content.some((c) => c.type === 'audio') && !existsSync(wav));
  const { value: written, res: delivered } = await run('render_audio', { ...previewArgs, expectedRevision: predicted.value.revision });
  ok('render can be written to a wav file', written.path === wav && statSync(wav).size > 10000 && readFileSync(wav).subarray(0, 4).toString() === 'RIFF');
  const attachment = delivered.content.find((c) => c.type === 'audio');
  const bytes = Buffer.from(attachment?.data ?? '', 'base64');
  const startByte = 44 + written.audioPreview.startFrame * 4;
  ok('the official client receives a separate stereo WAV containing exactly the requested PCM from the file',
    attachment?.mimeType === 'audio/wav' && bytes.length === predicted.value.audioPreview.bytes &&
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.readUInt16LE(22) === 2 && bytes.readUInt32LE(24) === 44100 &&
    bytes.readUInt16LE(34) === 16 && bytes.readUInt32LE(40) === bytes.length - 44 &&
    bytes.subarray(44).equals(readFileSync(wav).subarray(startByte, startByte + bytes.length - 44)) &&
    delivered.structuredContent?.audioPreview.frames === 14112 && !JSON.stringify(written).includes(attachment.data.slice(0, 50)));
  const heard = await modern('tools/call', { name: 'render_audio',
    arguments: { scope: 'pattern', range: { start: 0, end: 1 }, tailMode: 'cut', audioPreview: {} } });
  ok('per-request clients can hear the exact region with no destination or extra tail', heard.resultType === 'complete' &&
    heard.content.filter((c) => c.type === 'audio').length === 1 && heard.structuredContent?.audioPreview.frames === heard.structuredContent.frames &&
    !heard.structuredContent.path);

  const split = await must('export_stems', { dir: join(work, 'stems'), tail: 0 });
  ok('all mixer stems and the master are published as separate WAVs', split.files.length === split.tracks.length + 1 &&
    new Set(split.files).size === split.files.length && split.files.every((file) => readFileSync(file).subarray(0, 4).toString() === 'RIFF'));

  const crop = { scope: 'song', range: { start: 16, end: 20.5 }, sampleRate: 48000, bits: 24,
    dither: true, tailMode: 'wrap', tail: 0.25, limiter: false, masterEffects: false };
  const cropped = join(work, 'region.wav');
  const quote = await must('render_audio', { ...crop, path: cropped, dryRun: true });
  ok('an export preview predicts exact frames and leaves no file', quote.frames === 27000 && !existsSync(cropped));
  const excerpt = await must('render_audio', { ...crop, path: cropped, expectedRevision: quote.revision, fromStep: 16.5, toStep: 18.5 });
  const region = readFileSync(cropped);
  ok('a partial render writes the requested 24-bit region and measures a narrower interval', excerpt.seconds === 0.25 &&
    excerpt.frames === quote.frames && excerpt.steps === 4.5 && region.length === 44 + 27000 * 6 &&
    region.readUInt16LE(34) === 24 && region.readUInt32LE(24) === crop.sampleRate && !excerpt.silent);
  const multi = { ...crop, format: 'flac', dir: join(work, 'lossless') };
  const list = await must('export_stems', { ...multi, dryRun: true });
  ok('a stem preview does not create the target folder', !existsSync(multi.dir) && list.destinations.length === split.files.length);
  const made = await must('export_stems', { ...multi, expectedRevision: list.revision });
  ok('the preview and staged 24-bit FLAC files agree', made.files.length === list.destinations.length &&
    made.files.every((file, i) => {
      const data = readFileSync(file);
      return file === list.destinations[i] && data.subarray(0, 4).toString() === 'fLaC' &&
        ((data.readUInt16BE(20) >> 4) & 31) === 23 && data.readUInt32BE(22) === quote.frames;
    }));

  const copy = join(kitDir, 'Test 10.wav');
  copyFileSync(cropped, copy);
  copyFileSync(cropped, join(kitDir, 'Test 2.wav'));
  const lookup = await must('search_samples', { scope: 'folders', query: 'dry t*st', limit: 1, refresh: true });
  const next = await must('search_samples', { scope: 'folders', query: 'dry t*st', offset: lookup.page.nextOffset,
    expectedRevision: lookup.revision, expectedFolderRevision: lookup.folderRevision });
  ok('sample search includes unopened directories and pages in natural order',
    lookup.page.total === 2 && lookup.samples[0].name === 'Test 2.wav' && next.samples[0].path === copy && next.page.nextOffset === null);
  const imported = await must('import_sample', { path: cropped });
  const cached = await must('search_samples', { scope: 'project' });
  ok('sample search returns usable project IDs without importing new files', cached.samples.some((s) => s.id === imported.id && s.frames === quote.frames));
  ok('import_sample retains the rendered source rate, channel count and frames',
    imported.sampleRate === crop.sampleRate && imported.frames === quote.frames && imported.channels === 2);
  const pulse = await must('detect_tempo', { sample: imported.id, expectedRevision: cached.revision });
  ok('tempo detection reports the decoded source span without editing it', pulse.revision === cached.revision &&
    pulse.from === 0 && Math.abs(pulse.to - quote.frames / crop.sampleRate) < 1e-6 && !pulse.truncated && Array.isArray(pulse.candidates));
  const take = { type: 'audio', sample: imported.id, track: 124, length: 3, stretch: { mode: 'resample', bpm: 120 } };
  const takeIds = [{ $ref: 'takes.added.0.id' }, { $ref: 'takes.added.1.id' }];
  const blend = [
    { tool: 'set_project', arguments: { autoCrossfades: true } },
    { tool: 'add_clips', as: 'takes', arguments: { clips: [{ ...take, start: 0 }, { ...take, start: 1.5, gain: 0.5 }] } },
    { tool: 'edit_clips', arguments: { action: 'normalize', ids: takeIds, peakDb: -3, together: true } },
  ];
  const tryBlend = await must('apply_edits', { edits: blend, dryRun: true });
  const blended = await must('apply_edits', { edits: blend, expectedRevision: tryBlend.revision });
  const levels = blended.results[2].value.updated;
  const takes = await must('get_playlist', { track: 124 });
  ok('group normalization and automatic fades agree with the preview',
    JSON.stringify(tryBlend.results) === JSON.stringify(blended.results) && levels[0].gain === levels[1].gain * 2 &&
    takes.autoCrossfades && takes.clips[0].fadeOut === 1.5 && takes.clips[1].automaticFades[0] === 'fadeIn');
  const section = { start: 0, end: 4.5 };
  const beforeMix = await must('get_project', { detail: 'summary' });
  const proposal = await must('auto_mix', { dryRun: true, plan: false, range: section, expectedRevision: beforeMix.revision });
  const recording = proposal.stems.find((s) => s.playlistTrack === 124);
  ok('a mix preview lists the level changes separately from measured sources',
    proposal.scope === 'song' && proposal.changes.some((row) => row.beforeDb !== row.afterDb) &&
    proposal.changes.every((row) => !row.route && !row.effects && !row.sends && !row.pan));
  ok('Auto Mix previews a master-routed recording without disturbing the project',
    proposal.revision === beforeMix.revision && recording.rmsDb > -70 && recording.changeDb === 0 &&
    proposal.stems.find((s) => s.channel === piano.id).fader === 'channel' &&
    (await must('get_project', { detail: 'summary' })).revision === proposal.revision);
  const explicit = await must('edit_clips', { ids: levels.map((r) => r.id), action: 'crossfade', curve: 'equalPower', tension: 0.4 });
  const changedMix = await run('auto_mix', { expectedRevision: proposal.revision, range: section });
  ok('editing one fade invalidates the proposed mix', changedMix.error?.includes('revision'));
  ok('manual crossfades replace the automatic blend with mirrored curves',
    explicit.updated[0].fadeOutTension === -0.4 && explicit.updated[1].fadeInTension === 0.4);
  const routed = await must('update_clips', { clips: [
    { id: levels[0].id, pan: -1, mixer: 500 }, { id: levels[1].id, pan: 1, mixer: 0 },
  ] });
  const clipMix = await must('auto_mix', { dryRun: true, plan: false, range: section });
  const laneOutputs = clipMix.stems.filter((s) => s.playlistTrack === 124);
  ok('routed audio clips on one lane are measured through their own mixer paths',
    routed.updated[0].pan === -1 && routed.updated[1].mixer === 0 && laneOutputs.length === 2 &&
    laneOutputs.some((s) => s.mixer === 500 && s.fader === 500) && laneOutputs.some((s) => s.mixer === 0 && !s.changeDb));
  await must('history', { action: 'undo' });
  await must('history', { action: 'undo' });
  await must('history', { action: 'undo' });
  const comp = [
    { tool: 'add_clips', as: 'takes', arguments: { clips: [{ ...take, start: 1 }, { ...take, track: 125, start: 1 }] } },
    { tool: 'edit_takes', arguments: { action: 'stack', ids: takeIds } },
    { tool: 'edit_takes', arguments: { action: 'choose', ids: [takeIds[1]], range: { start: 1.5, end: 2.25 } } },
  ];
  const compPreview = await must('apply_edits', { edits: comp, dryRun: true });
  const compResult = await must('apply_edits', { edits: comp, expectedRevision: compPreview.revision });
  const phrase = (await must('get_playlist', { track: 125 })).clips.find((c) => c.take && !c.mute);
  ok('take selection previews exactly and only replaces the requested phrase',
    JSON.stringify(compPreview.results) === JSON.stringify(compResult.results) &&
    phrase?.take.pass === 2 && phrase.start === 1.5 && phrase.length === 0.75 && phrase.offset === 0.5);
  await must('history', { action: 'undo' });
  ok('undo removes a complete take comp', !(await must('get_playlist', { track: 125 })).clips.some((c) => c.take));
  const processing = { sample: imported.id, start: 100, end: 8100, reverse: true, channels: 'mono',
    normalizeDb: -1, fadeIn: 100, fadeOut: 50, name: 'Cut', destination: 'newSampler' };
  const measured = await must('edit_sample', { ...processing, dryRun: true });
  ok('a dry sample edit reports the decoded source, output peak and range without publication',
    measured.source.frames === imported.frames && measured.frames === 8000 && measured.channels === 1 &&
    Math.abs(measured.peak - 10 ** (-1 / 20)) < 1e-6 && (await must('get_project')).samples.length === 1);
  const processed = await must('edit_sample', { ...processing, expectedRevision: measured.revision });
  const withSampler = await must('get_project');
  ok('a measured edit publishes a float WAV and connects a new sampler to that copy',
    withSampler.samples.find((s) => s.id === processed.sample)?.bytes === 44 + 8000 * 4 &&
    withSampler.channels.find((c) => c.id === processed.channel)?.sampleId === processed.sample);
  const tagged = join(work, 'Layer_A4+KC2-B4+V1-64.wav');
  copyFileSync(cropped, tagged);
  const mapped = await must('set_zones', { channel: processed.channel, zones: [
    { path: tagged }, { sample: imported.id, lo: 'C5', hi: 'G10', root: 'D5' },
  ] });
  ok('file-based mapping reads studio notes, explicit limits and velocity tags',
    mapped.zones[0].root === 'A4' && mapped.zones[0].keys === 'C2-B4' &&
    mapped.zones[0].velocity[1] === 64 / 127 && mapped.zones[1].keys === 'C5-G10');
  const remap = [
    { tool: 'set_zones', arguments: { channel: processed.channel, clear: true } },
    { tool: 'slice_sample', arguments: { channel: processed.channel, mode: 'equal', count: 6, toPattern: true, bars: 3 } },
  ];
  const trySlices = await must('apply_edits', { edits: remap, dryRun: true });
  const sequenced = await must('apply_edits', { edits: remap, expectedRevision: trySlices.revision });
  ok('preview and commit agree on a three-bar slice map',
    trySlices.results[1].value.notesWritten === 6 && sequenced.applied &&
    JSON.stringify(trySlices.results) === JSON.stringify(sequenced.results));
  await must('history', { action: 'undo' });
  await must('history', { action: 'undo' });
  ok('undoing the two sampler edits restores the original library', (await must('get_project')).samples.length === 2);
  await must('history', { action: 'undo' });
  ok('one undo removes the processed recording and keeps the source', (await must('get_project')).samples.length === 1);
  await must('history', { action: 'undo' });

  // transport
  await must('transport', { action: 'seek', bar: 1 });
  const playing = await must('transport', { action: 'play' });
  await new Promise((res) => setTimeout(res, 700));
  const later = await must('transport', { action: 'status' });
  ok('transport plays and advances', playing.playing && later.playing && later.positionSteps > 0);
  const stopped = await must('transport', { action: 'stop' });
  ok('transport stops', !stopped.playing);

  // the window can be seen
  const shot = await client.callTool({ name: 'screenshot', arguments: {} });
  const img = shot.content.find((c) => c.type === 'image');
  ok('screenshot returns a PNG', img?.mimeType === 'image/png' && Buffer.from(img.data, 'base64').subarray(1, 4).toString() === 'PNG');

  // files, safety and undo
  const osp = join(work, 'song.osp');
  const refused = await run('new_project');
  ok('unsaved work is protected', /unsaved changes/.test(refused.error ?? ''));
  await must('save_project', { path: osp });
  await must('new_project');
  ok('new project is clean', (await must('get_project')).channels.length === 4);
  const reopened = await must('open_project', { path: osp });
  ok('saved project reopens intact', reopened.name === 'song' && reopened.channels.length === 5 && reopened.playlist.clipCount === 2 && reopened.automations.length === 1);
  const mid = join(work, 'song.mid');
  await must('export_midi', { path: mid });
  ok('midi export writes a file', readFileSync(mid).subarray(0, 4).toString() === 'MThd');

  await must('set_project', { bpm: 77 });
  await must('history', { action: 'undo' });
  ok('undo reverts agent edits', (await must('get_project')).bpm === 120);

  const bad = await run('set_notes', { channel: piano.id, notes: [{ pitch: 'H9', start: 0, length: 1 }] });
  ok('errors are reported as tool errors', bad.res.isError && /not a pitch/.test(bad.error));
  const invalid = await run('set_project', { bpm: 'fast' });
  ok('invalid arguments are rejected clearly', invalid.res.isError && /bpm must be number/.test(invalid.error));

  const archive = join(work, 'Studio package.zip');
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  const alternate = withEvents(buildFlp(), ev(99, 1), ev(241, utf16('Short')),
    ev(148, 96), ev(205, utf16('Bridge')), ev(233, item({ pos: 0, len: 384, track: 499, channel: 4 })));
  for (const [name, data] of [['Main.flp', buildFlp()], ['Versions/Edit.flp', alternate],
    ['Kicks/Big Kick.wav', readFileSync(cropped)], ['Clap.wav', readFileSync(cropped)]]) {
    await writer.add(name, new Uint8ArrayReader(data));
  }
  writeFileSync(archive, await writer.close());
  const preImport = await must('get_project', { detail: 'summary' });
  const listing = await must('inspect_flp', { path: archive });
  const archiveEntry = listing.entries[1];
  const inspect = await must('inspect_flp', { path: archive, archiveEntry });
  ok('inspecting packaged FLPs lists alternatives and samples without replacing the song', listing.chooseArchiveEntry &&
    inspect.matched === 2 && inspect.arrangements[1].name === 'Short' && inspect.arrangements[1].markers === 1 &&
    (await must('get_project', { detail: 'summary' })).revision === preImport.revision);
  const importedZip = await must('open_project', { path: archive, archiveEntry, arrangement: 1, force: true });
  const fromZip = await must('get_playlist');
  ok('a chosen FLP arrangement brings in its packaged audio and markers', importedZip.imported.arrangementName === 'Short' &&
    !importedZip.imported.missingSamples.length && importedZip.imported.markers === 1 && fromZip.clips[0].track === 499 &&
    fromZip.clips[0].type === 'audio' && importedZip.unsavedChanges);
  ok('a packaged sample renders through the imported Playlist', !(await must('render_audio', { scope: 'song' })).silent);

  const loose = join(work, 'Relocate.flp');
  writeFileSync(loose, buildFlp());
  const refs = (await must('inspect_flp', { path: loose })).samplePaths;
  const sampleFiles = refs.map((reference) => ({ reference, path: cropped }));
  const relinked = await must('open_project', { path: loose, force: true, sampleFiles });
  ok('explicit FLP samples load once and replace missing audio', relinked.imported.relinked === 2 &&
    !relinked.imported.missingSamples.length && relinked.samples.length === 1);

  const eqMeta = (await must('list_catalog', { kind: 'effects', query: 'peq' })).effects[0].params;
  ok('band shapes, slopes and switches are discoverable',
    eqMeta.find((m) => m.key === 'type1').options.includes('notch') &&
    eqMeta.find((m) => m.key === 'enabled2').type === 'boolean' && eqMeta.find((m) => m.key === 'slope3').options.length === 4);
  const eqSlot = { track: 4, slot: 0 };
  const eqPatch = { f3: 165, type3: 'highpass', slope3: '24 dB/oct', enabled2: false, q3: 0.7 };
  const equalized = await must('set_effect', { ...eqSlot, type: 'peq', params: eqPatch });
  ok('EQ settings come back in the mixer summary', Object.entries(eqPatch).every(([k, v]) => equalized.effects[0].params[k] === v));
  const workspace = await must('get_workspace');
  const inspector = await must('show_window', { window: 'effect', ...eqSlot, maximized: true, expectedRevision: workspace.revision });
  const openEditors = await read('workspace');
  const openEq = openEditors.windows.find((w) => w.window === 'effect');
  ok('an effect can be opened and located in the workspace without a screenshot', inspector.type === 'peq' && openEditors.active === 'effect' &&
    openEq.maximized && openEq.track === 4 && openEq.slot === 0 && openEq.bounds.width > 0 && openEditors.revision === workspace.revision);
  await must('show_window', { window: 'effect', ...eqSlot, maximized: false });
  await must('show_window', { window: 'effect', visible: false });
  const badShape = await run('set_effect', { ...eqSlot, params: { enabled2: true, slope3: '96 dB/oct' } });
  ok('an unsupported slope rolls back the entire edit', badShape.error?.includes('slope3') &&
    (await must('get_mixer_track', { track: 4 })).effects[0].params.enabled2 === false);

  const eqName = 'Thin out at 165';
  const savedFx = await must('save_effect_preset', { ...eqSlot, name: eqName });
  const eqPrograms = await must('list_catalog', { kind: 'effect_presets', source: 'saved', effect: 'peq' });
  ok('the saved EQ is available to another slot', savedFx.params.f3 === 165 && eqPrograms.presets.some((x) => x.name === eqName));
  const ab = await must('set_effect', { ...eqSlot, compare: 'B', preset: 'Vocal clarity' });
  ok('the comparison preserves the prior band settings', ab.effects[0].comparison.active === 'B' &&
    ab.effects[0].comparison.changes.f3 === 165 && ab.effects[0].params.f3 === 310);
  const recall = await must('set_effect', { ...eqSlot, compare: 'A' });
  ok('returning to A restores the original curve', recall.effects[0].params.f3 === 165 && recall.effects[0].params.enabled2 === false);
  const division = await must('set_effect', { ...eqSlot, slot: 2, type: 'delay', preset: 'Dotted eighth' });
  const echo = division.effects.find((s) => s.slot === 2);
  ok('delay reports note division and base milliseconds', echo.params.sync === '1/8 dotted' &&
    Math.abs(echo.delayMsAtProjectTempo - 45000 / (await must('get_project')).bpm) < 0.001);

  // the producer workflow, with real audio: setup, build, review, mix from stems, check
  await must('new_project', { force: true });
  const setup = await must('setup_song', { style: 'house', key: 'F minor' });
  ok('setup_song creates the band', setup.channels.length >= 10 && setup.bpm === 124 && setup.chords.join(' ') === 'Fm Eb Db Eb');
  const built = await must('build_song', { seed: 4, structure: 'short' });
  ok('build_song writes a 24-bar song', built.bars === 24 && built.clips > 10 && built.sections.length === 4);
  const review = await must('analyze_song');
  ok('the draft analyses clean', review.key.notesInKey >= 0.95 && review.harmony.bassFollowsChords === 1 && !review.warnings.some((w) => w.severity === 'warning'), JSON.stringify(review.warnings));
  // Drop the HTTP client during a real render. A following read waits for
  // the engine queue to drain, so a stray file would be visible by then.
  const abandoned = join(work, 'abandoned.wav');
  const controller = new AbortController();
  const request = fetch(url, {
    method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'abandoned', method: 'tools/call', params: { name: 'render_audio', arguments: { scope: 'song', path: abandoned } } }),
  });
  const timer = setTimeout(() => controller.abort(), 100);
  try { await request; } catch (err) { if (err.name !== 'AbortError') throw err; }
  finally { clearTimeout(timer); }
  await must('get_project');
  ok('a disconnected render request leaves no file and releases the queue', controller.signal.aborted && !existsSync(abandoned));

  const draft = await must('render_audio', { scope: 'song', stems: true, fromStep: 8 * 16, toStep: 16 * 16 });
  ok('render with stems reports every channel', draft.stems?.channels.length >= 8 && draft.stems.channels.every((c) => Number.isFinite(c.rmsDb)), JSON.stringify(draft.stems?.warnings));
  const mixed = await must('auto_mix', {});
  ok('auto_mix calibrates from stems', mixed.calibrated && mixed.stems.length >= 8 && mixed.master.peakDb <= -0.5, JSON.stringify(mixed.master));
  const after = await must('render_audio', { scope: 'song', stems: true });
  ok('the mixed song is audible, not clipping, and balanced', !after.silent && after.clippedSamples === 0 && after.peakDb > -9 && after.peakDb < -0.4 && after.rmsDb > -26, JSON.stringify({ peak: after.peakDb, rms: after.rmsDb, clipped: after.clippedSamples }));
  const spread = after.stems.channels.filter((c) => !['fx'].includes(c.role));
  const loudest = Math.max(...spread.map((c) => c.rmsDb)), quietest = Math.min(...spread.map((c) => c.rmsDb));
  ok('no channel is buried or dominating after the mix', loudest - quietest < 26 && after.stems.channels.every((c) => c.share < 0.6), JSON.stringify(after.stems.channels.map((c) => [c.name, c.rmsDb, c.share])));
  console.log('  stems after mixing:', after.stems.channels.map((c) => `${c.name} ${c.rmsDb} dB (${Math.round(c.share * 100)}%)`).join(' · '));
  console.log(`  master: peak ${after.peakDb} dB, rms ${after.rmsDb} dB over ${after.seconds} s; spectrum`, JSON.stringify(after.spectrum.energyShare));

  failed = results.some((r) => !r);
} catch (err) {
  console.error(err.stack || err);
  if (err.cause) console.error('Caused by', err.cause);
  if (appLog) console.error('Desktop log tail\n' + appLog);
} finally {
  await client.close().catch(() => {});
  await shutdown();
}
console.log(failed ? '\nMCP E2E FAILED' : '\nMCP E2E passed');
process.exit(failed ? 1 : 0);
