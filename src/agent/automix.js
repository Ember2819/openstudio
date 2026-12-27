// Calibration may take minutes. Measure a snapshot, keep the live graph untouched
// throughout, then publish the mixer settings in a single undo step.
import { watchProject } from '../projectio.js';
import { faderToGain } from '../util.js';
import { edit, fail, round } from './helpers.js';
import { applyMixPlan, gainToFader } from './music/mixing.js';
import { flattenSong } from './music/critique.js';
import { roleOf } from './music/roles.js';
import { MIX_ROLES } from './music/styles.js';
import { busiestWindow, measure } from './stems.js';

/** Set a channel's loudness by `db`, through its own mixer fader (or the channel volume when the track is shared). */
function nudge(store, ch, db) {
  const shared = ch.mixer === 0 || store.project.channels.filter((c) => c.mixer === ch.mixer).length > 1;
  if (shared) {
    const g = Math.sqrt(Math.max(1e-4, (ch.vol * ch.vol * 1.15 * Math.pow(10, db / 20)) / 1.15));
    ch.vol = Math.min(1, Math.max(0.02, round(g, 3)));
  } else {
    const m = store.project.mixer[ch.mixer];
    m.vol = round(gainToFader(faderToGain(m.vol) * Math.pow(10, db / 20)), 3);
  }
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

export async function autoMix(options, app, measureLevels = measure) {
  const unchanged = watchProject(app.store);
  const draft = { store: app.store.renderCopy(), engine: {}, signal: app.signal };
  const check = () => {
    app.signal?.throwIfAborted();
    if (!unchanged()) fail('The project changed during measurement. No mix changes were applied. Run auto_mix again.');
  };
  const render = async (context, opts) => {
    const levels = await measureLevels(context, opts);
    check();
    return levels;
  };
  const report = await calibrate(options, draft, render);
  check();
  commitMix(app, draft.store.project);
  return report;
}

async function calibrate(a, app, renderLevels) {
  const { store } = app;
  const proj = store.project;
  const style = a.style ?? proj.song?.style ?? 'pop';
  if (!proj.channels.length) fail('There are no channels to mix');
  const report = {};
  if (a.plan !== false) {
    report.plan = applyMixPlan(app, { style, bpm: proj.bpm });
  }
  if (a.calibrate === false) return { ...report, calibrated: false, next: 'render_audio to check the levels.' };

  const withNotes = flattenSong(store);
  const stems = proj.channels.filter((c) => (withNotes.notes.get(c.id) ?? []).length);
  if (!stems.length || withNotes.steps <= 0) return { ...report, calibrated: false, note: 'Nothing to render yet — write some notes (compose / build_song) and run auto_mix again to balance them.' };
  const { from, to } = busiestWindow(store);
  const strength = a.strength ?? 0.7;

  // Full-mix renders are the expensive part (a stem is a fraction of the cost), so the mix is measured only
  // twice: now, to know how loud everything is, and at the end, to set the master level with headroom.
  // The safety limiter is bypassed for both: it hides how hot a mix really is.
  const before = await renderLevels(app, { from, to, unlimited: true });
  if (before.peakDb < -80) return { ...report, calibrated: false, note: 'The render is silent: check that channels are not muted and have notes in the section that plays.' };
  const rows = new Map();
  let todo = stems.slice(0, 24);
  for (let pass = 0; pass < 2 && todo.length; pass++) {
    const adjustments = [];
    for (const ch of todo) {
      const role = roleOf(ch);
      const target = before.rmsDb + (MIX_ROLES[role] ?? MIX_ROLES.chords).rel;
      const stem = await renderLevels(app, { from, to, only: ch });
      const row = rows.get(ch.id) ?? rows.set(ch.id, { channel: ch.id, name: ch.name, role, changeDb: 0 }).get(ch.id);
      if (stem.rmsDb < -70) { row.note = 'silent in the measured bars'; continue; }
      row.rmsDb = round(stem.rmsDb, 1);
      row.targetDb = round(target, 1);
      const delta = Math.max(-8, Math.min(6, (target - stem.rmsDb) * strength));
      if (Math.abs(delta) > (pass ? 1.5 : 0.4)) { adjustments.push({ ch, delta }); row.changeDb = round(row.changeDb + delta, 1); }
    }
    if (!adjustments.length) break;
    for (const { ch, delta } of adjustments) nudge(store, ch, delta);
    // channels do not affect each other's solo level, so only the ones that moved a lot need a second look
    todo = adjustments.filter(({ delta }) => Math.abs(delta) > 3).map(({ ch }) => ch);
  }

  const ceiling = -2;
  const hot = await renderLevels(app, { from, to, unlimited: true });
  let masterDb = 0;
  if (hot.peakDb > ceiling || hot.peakDb < -14) {
    masterDb = Math.max(-18, Math.min(6, ceiling - hot.peakDb));
    proj.mixer[0].vol = round(gainToFader(faderToGain(proj.mixer[0].vol) * Math.pow(10, masterDb / 20)), 3);
  }
  const rows_ = [...rows.values()];
  return {
    ...report, calibrated: true,
    measuredBars: `${from / store.barSteps + 1}-${to / store.barSteps}`,
    stems: rows_,
    master: { peakDb: round(hot.peakDb + masterDb, 1), rmsDb: round(hot.rmsDb + masterDb, 1), faderChangeDb: round(masterDb, 1), before: { peakDb: round(before.peakDb, 1), rmsDb: round(before.rmsDb, 1) }, note: 'levels before the final safety limiter' },
    next: 'render_audio (stems: true) to confirm, and listen on the user\'s side: tell them what you changed.',
  };
}
