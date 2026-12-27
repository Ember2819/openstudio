import { bool, choice, int, num, step, obj, ref, str } from '../schema.js';
import { AudioResult, channelOf, fail, patternOf } from '../helpers.js';
import { analyze, BANDS } from '../analysis.js';
import { TempoMap } from '../../tempo.js';
import { exportStore, exportPlan, renderExport, encodeExport } from '../../audio/export.js';
import { exportStemFiles, stemName } from '../../audio/stem-export.js';
import { encodeWavAsync } from '../../audio/wav.js';
import { MP3_BITRATES } from '../../audio/mp3.js';
import { projectRevision } from '../revision.js';
import { roleOf } from '../music/roles.js';
import { busiestWindow, measure, measureSources, stemSources, stemLabel } from '../stems.js';

const MAX_SECONDS = 900;
const OUTPUT = {
  scope: choice(['auto', 'pattern', 'song', 'loop'], 'Project mode (auto), pattern, playlist or current playlist loop'),
  pattern: ref('Pattern to export in Pattern mode. Defaults to the selected pattern.'),
  range: obj({ start: step('First step'), end: step('End step, exclusive') }, ['start', 'end'],
    'Export only this range in absolute steps. Use instead of scope loop.'),
  sampleRate: int('Sample rate in Hz (default 44100). MP3 uses 32000, 44100 or 48000 Hz, otherwise resamples to 44100.', { minimum: 8000, maximum: 96000 }),
  bits: int('Integer PCM depth (default 16) or 32-bit float for WAV', { enum: [16, 24, 32] }),
  bitrate: int('MP3 only, in kbps (default 320)', { enum: MP3_BITRATES }),
  dither: bool('Add triangular dither on conversion to integer PCM (default false)'),
  tailMode: choice(['leave', 'cut', 'wrap'], 'Leave release audio after the end (default), cut at the boundary, or fold the release into the start of a loop'),
  tail: num('Release length in seconds for leave or wrap (default 2)', { minimum: 0, maximum: 20 }),
  insertEffects: bool('Include enabled insert effects (default true)'),
  masterEffects: bool('Include enabled master effects (default true)'),
  limiter: bool('Limit master sample peaks to -2 dB before encoding (default true)'),
  dryRun: bool('Preview range, duration, format and destination without rendering or writing files'),
  expectedRevision: str('Require this project revision from a preview or get_project', { minLength: 1, maxLength: 128 }),
};

function prepare(store, a, format) {
  const target = a.path ?? a.dir;
  if (target != null && (!/^(?:\/|~(?:[\\/]|$)|[a-z]:[\\/]|\\\\)/i.test(target) || target.includes('\0'))) {
    fail('Choose an absolute output path or start it with ~/.');
  }
  const revision = projectRevision(store);
  if (a.expectedRevision && revision !== a.expectedRevision) fail('Project revision mismatch. Preview the export again.');
  const scope = !a.scope || a.scope === 'auto' ? store.project.mode : a.scope;
  if (a.pattern != null && scope !== 'pattern') fail('Use scope "pattern" to export a particular pattern.');
  const pattern = scope === 'pattern' ? patternOf(store, a.pattern)?.id : undefined;
  let plan;
  try { plan = exportPlan(store, { ...a, pattern, tail: a.tail ?? 2, format }); }
  catch (error) { fail(error.message); }
  if (plan.renderSeconds > MAX_SECONDS) fail(`That would be ${Math.ceil(plan.renderSeconds)} s of audio. Choose a range of at most ${MAX_SECONDS} s including the tail.`);
  const { from, to, bars, seconds, frames, sampleRate, bits, dither, bitrate, tailMode, tail, insertEffects, masterEffects, limiter } = plan;
  const fileRate = format === 'mp3' && ![32000, 44100, 48000].includes(sampleRate) ? 44100 : sampleRate;
  const output = { format, bits, dither, bitrate, fileRate, tailMode, tail, insertEffects, masterEffects, limiter };
  const info = { revision, scope, pattern, range: { start: from, end: to }, steps: to - from, bars, sampleRate, frames, renderSeconds: seconds, output };
  return { plan, info };
}

// Preview the exact rendered interval, including folded tails and effect
// latency compensation. Never encode or copy the rest of a long session.
function previewPlan(store, plan, { startStep = plan.from, seconds = 4 }) {
  if (startStep < plan.from || startStep >= plan.to) fail('Choose an audioPreview.startStep inside the render range.');
  const tempo = new TempoMap(store, plan.mode);
  const { sampleRate } = plan;
  const startFrame = Math.round((tempo.timeAt(startStep) - tempo.timeAt(plan.from)) * sampleRate);
  const frames = Math.min(Math.round(seconds * sampleRate), plan.frames - startFrame);
  if (frames < 1) fail('The audio preview starts beyond the last rendered sample.');
  return { startStep, startFrame, frames, seconds: frames / sampleRate, sampleRate, channels: 2,
    bits: 16, bytes: 44 + frames * 4, mimeType: 'audio/wav' };
}

export function encodePreview(rendered, { startFrame, frames }, signal) {
  return encodeWavAsync({
    sampleRate: rendered.sampleRate, numberOfChannels: 2, length: frames,
    getChannelData: (c) => rendered.getChannelData(c).subarray(startFrame, startFrame + frames),
  }, { bits: 16, signal });
}

/** Per-channel loudness / brightness over a window, plus what that says about the balance. */
async function stemReport(app, win, plan) {
  const { store } = app;
  const settings = { ...win, unlimited: !plan.limiter };
  const players = stemSources(store, win);
  const mix = await measure(app, settings);
  const rows = [];
  const levels = await measureSources(app, { ...settings, withSpectrum: true }, players.slice(0, 24));
  for (const [i, m] of levels.entries()) {
    const ch = players[i];
    rows.push({ ...stemLabel(ch), name: ch.name, role: ch.lane == null ? roleOf(ch) : 'audio', rmsDb: Math.round(m.rmsDb * 10) / 10, peakDb: Math.round(m.peakDb * 10) / 10, centroidHz: m.centroidHz, band: m.dominantBand, power: m.rms ** 2 });
  }
  const total = rows.reduce((s, r) => s + r.power, 0) || 1;
  const warnings = [];
  if (players.length > rows.length) warnings.push(`Showing the first ${rows.length} of ${players.length} active sources.`);
  for (const r of rows) {
    r.share = Math.round((r.power / total) * 100) / 100;
    delete r.power;
    if (r.role !== 'fx' && r.rmsDb < mix.rmsDb - 24) warnings.push(`"${r.name}" is ${Math.round(mix.rmsDb - r.rmsDb)} dB below the mix: nearly inaudible. Raise its fader (update_mixer_track) or auto_mix.`);
    if (r.share > 0.5 && rows.length > 2) warnings.push(`"${r.name}" holds ${Math.round(r.share * 100)}% of the energy and will dominate the mix: lower it.`);
  }
  const low = rows.filter((r) => ['sub', 'bass', 'lowMid'].includes(r.band) && r.share > 0.12);
  if (low.length > 2) warnings.push(`${low.map((r) => `"${r.name}"`).join(', ')} all sit in the low range and will mask each other: high-pass the chords / pads, or move parts up an octave.`);
  return { range: { start: win.from, end: win.to }, barsMeasured: `${Math.floor(win.from / store.barSteps) + 1}-${Math.ceil(win.to / store.barSteps)}`, mixRmsDb: Math.round(mix.rmsDb * 10) / 10, mixPeakDb: Math.round(mix.peakDb * 10) / 10, channels: rows, warnings };
}

export const tools = [
  {
    name: 'export_stems',
    title: 'Export stems',
    description: 'Write one post-fader file per used mixer insert plus the master into a folder. Uses the same range, format, effect and tail settings as render_audio. Renders in groups of up to 15 inserts. Stages all files before publishing them. Preview names with dryRun.',
    inputSchema: obj({
      dir: str('Absolute path of the output folder (required unless dryRun)', { minLength: 1 }),
      format: choice(['wav', 'flac', 'mp3'], 'Audio file format (default wav). Prefer WAV or FLAC for aligned stems.'),
      ...OUTPUT,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, title: 'Export stems' },
    async run(a, app) {
      if (!a.dir && !a.dryRun) fail('Choose a destination folder with dir.');
      const { plan, info } = prepare(app.store, a, a.format ?? 'wav');
      const tracks = app.actions.stemTracks(app.store.project);
      if (!tracks.length) fail('Route at least one channel or playlist track to a mixer insert before exporting stems.');
      const dir = a.dir?.replace(/[\\/]+$/, '');
      const path = (name) => dir == null ? name : `${dir}/${name}`;
      if (a.dryRun) return {
        ...info, dryRun: true, tracks,
        destinations: [0, ...tracks].map((i) => path(stemName(app.store.project, i, plan.format))),
      };
      const result = await exportStemFiles(exportStore(app.store, plan), plan, tracks, {
        signal: app.signal, exportBatch: app.files.exportBatch,
        write: (name, data, batch) => app.files.write(path(name), data, batch),
      });
      return { ...info, ...result };
    },
  },
  {
    name: 'render_audio',
    title: 'Render and analyse audio',
    description: 'Render offline and report peak, RMS, crest, clipping, stereo correlation, loudness by bar, spectral energy, centroid and warnings. Optionally attach a short WAV with audioPreview or write a WAV, FLAC or MP3. range changes the exported audio, fromStep and toStep only narrow analysis. Playback is unaffected.',
    inputSchema: obj({
      ...OUTPUT,
      channel: ref('Render only this channel (others are silenced)'),
      audioPreview: obj({
        startStep: step('Absolute step inside the render range (default range start)'),
        seconds: num('Maximum preview length in seconds (default 4, up to 10)', { minimum: 0.01, maximum: 10 }),
      }, [], 'Attach a 16-bit stereo WAV as MCP audio content, independent of file and analysis options. Use {} for the first four seconds. A dry run only reports the size.'),
      fromStep: step('Start analysis at this absolute step inside the render (does not trim the file)'),
      toStep: step('Stop analysis at this absolute step (does not trim the file)'),
      path: str('Also write the render to this path ending in .wav, .flac or .mp3', { minLength: 1 }),
      stems: bool('Also report channel and Playlist audio track levels and masking over the analysis range, explicit export range or busiest four bars (up to 24 sources and 64 bars)'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, title: 'Render and analyse audio' },
    async run(a, app) {
      const format = a.path ? /\.(wav|mp3|flac)$/i.exec(a.path)?.[1].toLowerCase() : 'wav';
      if (!format) fail('Choose a WAV, MP3 or FLAC file extension for the render.');
      const { plan, info } = prepare(app.store, a, format);
      const only = a.channel === undefined ? null : channelOf(app.store, a.channel);
      const from = a.fromStep ?? plan.from;
      const to = Math.min(a.toStep ?? plan.to, plan.to);
      if (from < plan.from || to <= from) fail('Choose an analysis interval inside the export range with toStep after fromStep.');
      const explicit = a.range || a.scope === 'loop' || a.fromStep != null || a.toStep != null;
      if (a.stems && explicit && to - from > 64 * app.store.barSteps) fail('Channel analysis covers at most 64 bars. Narrow it with fromStep and toStep.');
      if (a.audioPreview) info.audioPreview = previewPlan(app.store, plan, a.audioPreview);
      if (a.dryRun) return { ...info, dryRun: true, channel: only?.id ?? null, destination: a.path };
      const store = exportStore(app.store, plan, only?.id);
      const tempo = new TempoMap(store);
      const at = (step) => tempo.timeAt(step) - tempo.timeAt(plan.from);
      const { sampleRate } = plan;
      const { signal } = app;
      const rendered = await renderExport(store, plan, { signal });
      // Anchor windows to actual bar boundaries. A tempo change can make
      // adjacent bars very different durations in seconds.
      const windowEnds = [];
      for (let bar = Math.floor(from / store.barSteps) + 1; bar * store.barSteps <= to; bar++) {
        windowEnds.push(at(bar * store.barSteps));
      }
      const result = {
        ...info, channel: only?.id ?? null, bpm: store.project.bpm,
        bandsHz: Object.fromEntries(BANDS.map(([name, lo, hi]) => [name, `${lo}-${hi}`])),
        ...analyze(rendered.getChannelData(0), rendered.getChannelData(1), sampleRate, {
          windowEnds, from: at(from),
          to: a.toStep === undefined ? undefined : at(to),
        }),
      };
      if (a.stems) result.stems = await stemReport({ store, signal }, explicit ? { from, to } : busiestWindow(store), plan);
      const wav = info.audioPreview && await encodePreview(rendered, info.audioPreview, signal);
      if (a.path) {
        const data = await encodeExport(rendered, plan, { signal });
        signal?.throwIfAborted();
        result.path = await app.files.write(a.path, data);
      }
      return wav ? new AudioResult(result, wav) : result;
    },
  },
];
