import { bool, choice, int, num, step, obj, ref, str } from '../schema.js';
import { channelOf, fail, patternOf } from '../helpers.js';
import { analyze, BANDS } from '../analysis.js';
import { TempoMap } from '../../tempo.js';
import { renderSteps } from '../../audio/render.js';
import { exportStemFiles } from '../../audio/stem-export.js';
import { encodeWavAsync } from '../../audio/wav.js';
import { encodeFlac } from '../../audio/flac.js';
import { encodeMp3 } from '../../audio/mp3.js';
import { roleOf } from '../music/roles.js';
import { flattenSong } from '../music/critique.js';
import { busiestWindow, measure } from '../stems.js';

const MAX_SECONDS = 900;

/** Per-channel loudness / brightness over a window, plus what that says about the balance. */
async function stemReport(app, a, steps, channels) {
  const { store } = app;
  const win = a.fromStep !== undefined || a.toStep !== undefined
    ? { from: a.fromStep ?? 0, to: Math.min(steps, a.toStep ?? steps) }
    : busiestWindow(store);
  if (win.to - win.from > 64 * store.barSteps) fail('Stems over more than 64 bars take too long: narrow it with fromStep / toStep');
  const { notes } = flattenSong(store);
  const players = channels.filter((c) => (notes.get(c.id) ?? []).length).slice(0, 24);
  const mix = await measure(app, { ...win });
  const rows = [];
  for (const ch of players) {
    const m = await measure(app, { ...win, only: ch, withSpectrum: true });
    rows.push({ channel: ch.id, name: ch.name, role: roleOf(ch), rmsDb: Math.round(m.rmsDb * 10) / 10, peakDb: Math.round(m.peakDb * 10) / 10, centroidHz: m.centroidHz, band: m.dominantBand, power: m.rms ** 2 });
  }
  const total = rows.reduce((s, r) => s + r.power, 0) || 1;
  const warnings = [];
  for (const r of rows) {
    r.share = Math.round((r.power / total) * 100) / 100;
    delete r.power;
    if (r.role !== 'fx' && r.rmsDb < mix.rmsDb - 24) warnings.push(`"${r.name}" is ${Math.round(mix.rmsDb - r.rmsDb)} dB below the mix: nearly inaudible. Raise its fader (update_mixer_track) or auto_mix.`);
    if (r.share > 0.5 && rows.length > 2) warnings.push(`"${r.name}" holds ${Math.round(r.share * 100)}% of the energy and will dominate the mix: lower it.`);
  }
  const low = rows.filter((r) => ['sub', 'bass', 'lowMid'].includes(r.band) && r.share > 0.12);
  if (low.length > 2) warnings.push(`${low.map((r) => `"${r.name}"`).join(', ')} all sit in the low range and will mask each other: high-pass the chords / pads, or move parts up an octave.`);
  return { barsMeasured: `${win.from / store.barSteps + 1}-${win.to / store.barSteps}`, mixRmsDb: Math.round(mix.rmsDb * 10) / 10, mixPeakDb: Math.round(mix.peakDb * 10) / 10, channels: rows, warnings };
}

export const tools = [
  {
    name: 'export_stems',
    title: 'Export stems',
    description: 'Write one 16-bit WAV per used mixer track (post-fader, every insert that a channel, playlist track or send feeds, or that has effects) plus the master into a folder — like FL Studio\'s "split mixer tracks" export. Renders the song (or the pattern in pattern mode) in batches of up to 15 tracks. Writes the files after all stems are encoded and returns their paths.',
    inputSchema: obj({
      dir: str('Absolute path of an existing folder'),
      tail: num('Seconds of release/reverb tail after the last step (default 2)', { minimum: 0, maximum: 20 }),
    }, ['dir']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, title: 'Export stems' },
    async run(a, app) {
      const store = app.store.renderCopy();
      const proj = store.project;
      const steps = proj.mode === 'song' ? store.playlistEndStep() : store.patternSteps(store.currentPattern);
      if (steps <= 0) fail('Nothing to export — the playlist has no clips (or switch to pattern mode)');
      const tracks = app.actions.stemTracks(proj);
      if (!tracks.length) fail('Nothing is routed to a mixer insert, so there are no stems — route channels to their own tracks first (update_channel mixer, or manage_channel)');
      if (new TempoMap(store).timeAt(steps) + (a.tail ?? 2) > MAX_SECONDS) fail(`The song is longer than ${MAX_SECONDS} s`);
      const dir = a.dir.replace(/[\\/]+$/, '');
      return exportStemFiles(store, steps, tracks, {
        tail: a.tail ?? 2, signal: app.signal, exportBatch: app.files.exportBatch,
        write: (name, data, batch) => app.files.write(`${dir}/${name}`, data, batch),
      });
    },
  },
  {
    name: 'render_audio',
    title: 'Render and analyse audio',
    description: 'Render the project offline (the same engine as playback and Export audio) and analyse the result, since you cannot listen: peak / RMS / crest in dBFS, clipped samples, stereo correlation, a loudness timeline (one entry per bar, merged for long pieces), spectral balance (share of energy per band + centroid) and plain-language warnings. scope "pattern" renders the selected (or given) pattern, "song" the playlist, "auto" follows the project mode. Restrict to one channel to judge it in isolation. Optionally writes a 16-bit WAV, FLAC or 320 kbps MP3 file. Playback is not affected.',
    inputSchema: obj({
      scope: choice(['auto', 'pattern', 'song'], 'What to render (default auto)'),
      pattern: ref('Pattern (with scope "pattern"; default the selected one)'),
      channel: ref('Render only this channel (others are silenced)'),
      fromStep: step('Analyse from this step (default 0)'),
      toStep: step('Analyse up to this step (default the end)'),
      tail: num('Seconds of release/reverb tail to include after the last step (default 2)', { minimum: 0, maximum: 20 }),
      path: str('Also write the render to this absolute path: .wav (16-bit), .flac (lossless, smaller) or .mp3 (320 kbps)'),
      sampleRate: int('Sample rate for the render (default 44100)', { minimum: 8000, maximum: 96000 }),
      stems: bool('Also render every channel on its own (over the busiest 4 bars, or fromStep-toStep) and report its level, brightness and share of the mix, with warnings about channels that are inaudible, dominate, or fight for the same range'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, title: 'Render and analyse audio' },
    async run(a, app) {
      const scope = (a.scope ?? 'auto') === 'auto' ? app.store.project.mode : a.scope;
      const pat = scope === 'pattern' ? patternOf(app.store, a.pattern) : null;
      const only = a.channel === undefined ? null : channelOf(app.store, a.channel);
      const store = app.store.renderCopy({ mode: scope, pattern: pat?.id, solo: only?.id });
      const proj = store.project;
      const tempo = new TempoMap(store);
      const steps = scope === 'song' ? store.playlistEndStep() : store.patternSteps(store.currentPattern);
      if (steps <= 0) fail('Nothing to render — the playlist has no clips (add clips, or use scope "pattern")');
      const from = a.fromStep ?? 0;
      const to = Math.min(a.toStep ?? steps, steps);
      if (to <= from) fail('Choose a range inside the arrangement with toStep after fromStep.');
      if (a.path && !/\.(wav|mp3|flac)$/i.test(a.path)) fail('Choose a WAV, MP3 or FLAC file extension for the render.');
      const seconds = tempo.timeAt(steps) + (a.tail ?? 2);
      if (seconds > MAX_SECONDS) fail(`That would be ${Math.round(seconds)} s of audio; the limit is ${MAX_SECONDS} s`);
      const sampleRate = a.sampleRate ?? 44100;
      const { signal } = app;
      const rendered = await renderSteps(store, steps, { tail: a.tail ?? 2, sampleRate, signal });
      // Anchor windows to actual bar boundaries. A tempo change can make
      // adjacent bars very different durations in seconds.
      const windowEnds = [];
      for (let bar = Math.floor(from / store.barSteps) + 1; bar * store.barSteps <= to; bar++) {
        windowEnds.push(tempo.timeAt(bar * store.barSteps));
      }
      const result = {
        scope, channel: only?.id ?? null, steps, bars: steps / store.barSteps, bpm: proj.bpm, sampleRate,
        bandsHz: Object.fromEntries(BANDS.map(([name, lo, hi]) => [name, `${lo}-${hi}`])),
        ...analyze(rendered.getChannelData(0), rendered.getChannelData(1), sampleRate, {
          windowEnds, from: tempo.timeAt(from),
          to: a.toStep === undefined ? undefined : tempo.timeAt(to),
        }),
      };
      if (a.stems) result.stems = await stemReport({ store, signal }, a, steps, proj.channels);
      if (a.path) {
        const data = /\.flac$/i.test(a.path) ? await encodeFlac(rendered, { signal })
          : /\.mp3$/i.test(a.path) ? await encodeMp3(rendered, { bitrate: 320, signal }) : await encodeWavAsync(rendered, { signal });
        signal?.throwIfAborted();
        result.path = await app.files.write(a.path, data);
      }
      return result;
    },
  },
];
