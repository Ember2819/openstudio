// Calibration can take minutes. Render a disposable store, then publish just
// its mix in one undo step if the project is still the one we measured.
import { watchProject } from '../projectio.js';
import { channelGain, faderToGain, gainToFader } from '../util.js';
import { dedicatedInsert, mixerSources } from '../mixersources.js';
import { TempoMap } from '../tempo.js';
import { edit, fail, guardRecording, round } from './helpers.js';
import { projectRevision } from './revision.js';
import { mixChanges } from './mixchanges.js';
import { applyMixPlan } from './music/mixing.js';
import { flattenSong } from './music/critique.js';
import { roleOf } from './music/roles.js';
import { MIX_ROLES } from './music/styles.js';
import { busiestWindow, measure, measureSources, stemSources, stemLabel } from './stems.js';

// A split pad kit needs one adjustment before the split. A shared insert
// cannot be moved for just one of its inputs. Never fight a linked control.
function adjustment(p, inputs, source, linked) {
  const i = source.mixer;
  const src = inputs[i], m = p.mixer[i];
  const dedicated = source.lane != null
    ? i && !m.group && !m.bus && !src.receives.length && !src.channels.length && !src.pads.length && src.lanes.length === 1
    : dedicatedInsert(p, inputs, source) && !source.pads?.some((pad) => pad.mixer != null && pad.mixer !== i);
  if (dedicated && !src.controls.has('vol') && m.vol > 0) return { control: m, track: i };
  if (source.lane == null && !linked.has(source.id) && source.vol > 0) return { control: source };
  return null;
}

/** Return the actual change after clamping. The master fader is after its effects. */
function nudge({ control, track }, db) {
  const gain = track == null ? channelGain : faderToGain;
  const initial = gain(control.vol);
  if (!initial) return 0;
  const target = initial * Math.pow(10, db / 20);
  control.vol = track == null ? Math.min(1, Math.sqrt(target / 1.15)) : gainToFader(target);
  return 20 * Math.log10(gain(control.vol) / initial);
}

function commitMix(app, draft) {
  const { store, engine } = app;
  const p = store.project;
  edit(store, () => {
    // Keep the selected channel and references held by open instrument editors.
    for (let i = 0; i < p.channels.length; i++) {
      p.channels[i].mixer = draft.channels[i].mixer;
      p.channels[i].vol = draft.channels[i].vol;
    }
    for (let i = 0; i < p.mixer.length; i++) {
      const next = draft.mixer[i];
      const m = p.mixer[i];
      if (JSON.stringify(m) === JSON.stringify(next)) continue;
      for (let slot = 0; slot < m.fx.length; slot++) {
        if (JSON.stringify(m.fx[slot]) !== JSON.stringify(next.fx[slot])) store.replaceEffect(i, slot, next.fx[slot]);
      }
      Object.assign(m, { ...next, fx: m.fx });
    }
  });
  engine.syncAll();
  store.emit('mixer');
  store.emit('mixerSelection');
  store.emit('channels');
}

export async function prepareMix(options, app, measureLevels = measure, progress = () => {}) {
  const { store, signal } = app;
  const revision = projectRevision(store);
  if (options.expectedRevision && options.expectedRevision !== revision) fail('Project revision mismatch. Preview the mix again.');
  const unchanged = watchProject(store, { selection: !!options.expectedRevision });
  const scope = options.scope ?? store.project.mode;
  const draft = { store: store.renderCopy({ mode: scope }), engine: {}, signal };
  const check = () => {
    signal?.throwIfAborted();
    if (!unchanged()) fail('The project changed during measurement. No mix changes were applied. Preview the mix again.');
  };
  const render = async (context, opts) => {
    const levels = await measureLevels(context, opts);
    check();
    if (![levels.rmsDb, levels.peakDb].every(Number.isFinite)) fail('A mixer output returned an invalid level. Check your effects.');
    return levels;
  };
  const report = await calibrate(options, draft, render, progress);
  check();
  const changes = mixChanges(store.project, draft.store.project);
  const changed = changes.length > 0;
  const commit = () => {
    check();
    guardRecording(app);
    if (changed) commitMix(app, draft.store.project);
  };
  return { report: { ...report, scope, changes, changed, revision }, proposed: draft.store.project, verify: check, commit };
}

export async function autoMix(options, app, measureLevels = measure) {
  if (!options.dryRun) guardRecording(app);
  const { report, commit } = await prepareMix(options, app, measureLevels);
  if (!options.dryRun) commit();
  return {
    ...report, dryRun: !!options.dryRun, revision: projectRevision(app.store),
    next: options.dryRun ? 'Call auto_mix with the same settings and expectedRevision to apply.' : 'Use render_audio to check levels.',
  };
}

async function calibrate(a, app, renderLevels, progress) {
  const { store } = app;
  const p = store.project;
  const style = a.style ?? p.song?.style ?? 'pop';
  const report = {};
  const hasAudio = p.mode === 'song' && p.playlist.clips.some((c) => c.type === 'audio');
  if (!p.channels.length && !hasAudio) fail('There are no channels or recordings to mix');
  const plan = a.plan !== false && p.channels.length > 0;
  const original = plan && a.calibrate !== false ? store.renderCopy() : null;
  if (plan) report.plan = applyMixPlan(app, { style, bpm: p.bpm });
  if (a.calibrate === false) return { ...report, calibrated: false };

  const song = flattenSong(store);
  const win = a.range ? { from: a.range.start, to: a.range.end } : busiestWindow(store, 4, song);
  const { from, to } = win;
  if (a.range) {
    if (from >= to || to > song.steps) fail('Choose a measurement range inside the current song or pattern.');
    const clock = new TempoMap(store);
    if (to - from > 64 * store.barSteps || clock.timeAt(to) - clock.timeAt(from) > 900) fail('Choose at most 64 bars and 15 minutes to measure.');
  }
  const stems = stemSources(store, win, song);
  if (!stems.length || song.steps <= 0) return { ...report, calibrated: false, note: 'Nothing to render here. Select a passage with notes or recordings.' };
  const inputs = mixerSources(p);
  const linked = new Set([...p.automations, ...p.controllerLinks]
    .map((l) => l.target).filter((t) => t.kind === 'channel' && t.param === 'vol').map((t) => t.id));
  const strength = a.strength ?? 0.7;
  // Bypass the final safety limiter on both individual and full-mix passes.
  const opts = { from, to, unlimited: true };
  progress(0, 'Measuring mix');
  // Balance against the planned sound. Report the actual original mix
  // so changes to the master chain are included in a before/after check.
  const reference = await renderLevels(app, opts);
  if (reference.peakDb < -80) return { ...report, calibrated: false, note: 'The render is silent. Check mute, solo, routing and playback range.' };
  const before = original && mixChanges(original.project, p).length
    ? await renderLevels({ ...app, store: original }, opts)
    : reference;
  const rows = new Map();
  let todo = stems.slice(0, a.maxSources ?? 24);
  if (todo.length < stems.length) report.skippedSources = stems.length - todo.length;
  for (let pass = 0; pass < 2 && todo.length; pass++) {
    const adjustments = [];
    const results = await measureSources(app, opts, todo, {
      render: renderLevels,
      onStart: (source, done) => progress(0.05 + 0.42 * (pass + done / todo.length), (pass ? 'Checking ' : 'Measuring ') + source.name),
    });
    for (const [i, source] of todo.entries()) {
      const role = source.lane == null ? roleOf(source) : 'audio';
      const target = reference.rmsDb + (MIX_ROLES[role]?.rel ?? -10);
      const stem = results[i];
      const row = rows.get(source) ?? { ...stemLabel(source), name: source.name, role, changeDb: 0 };
      rows.set(source, row);
      if (stem.rmsDb < -70) { row.note = 'Silent in the measured bars'; continue; }
      row.initialRmsDb ??= round(stem.rmsDb, 1);
      row.rmsDb = round(stem.rmsDb, 1);
      row.targetDb = round(target, 1);
      const fader = adjustment(p, inputs, source, linked);
      if (!fader) { row.note = 'No independent, unlinked fader'; continue; }
      row.fader = fader.track == null ? 'channel' : fader.track;
      const delta = Math.max(-8, Math.min(6, (target - stem.rmsDb) * strength));
      if (Math.abs(delta) > (pass ? 1.5 : 0.4)) adjustments.push({ source, fader, delta, row });
    }
    todo = [];
    for (const { source, fader, delta, row } of adjustments) {
      const applied = nudge(fader, delta);
      row.changeDb = round(row.changeDb + applied, 1);
      if (Math.abs(delta - applied) > 0.05) row.note = 'Fader reached its limit';
      else if (Math.abs(applied) > 3) todo.push(source);
    }
  }

  const ceiling = -2;
  progress(0.92, 'Checking master');
  const hot = await renderLevels(app, opts);
  let masterDb = 0;
  const linkedMaster = inputs[0].controls.has('vol');
  if (!linkedMaster && (hot.peakDb > ceiling || hot.peakDb < -14)) {
    masterDb = nudge({ control: p.mixer[0], track: 0 }, Math.max(-18, Math.min(6, ceiling - hot.peakDb)));
  }
  progress(1, 'Ready');
  return {
    ...report, calibrated: true,
    range: { start: from, end: to },
    measuredBars: `${Math.floor(from / store.barSteps) + 1}-${Math.ceil(to / store.barSteps)}`,
    stems: [...rows.values()],
    master: {
      peakDb: round(hot.peakDb + masterDb, 1), rmsDb: round(hot.rmsDb + masterDb, 1), faderChangeDb: round(masterDb, 1),
      before: { peakDb: round(before.peakDb, 1), rmsDb: round(before.rmsDb, 1) },
      linked: linkedMaster,
      note: linkedMaster ? 'Linked master fader kept. Levels before the final safety limiter.' : 'Levels before the final safety limiter.',
    },
  };
}
