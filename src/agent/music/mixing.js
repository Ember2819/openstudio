// Role-based mix settings, shared returns and a gentle master chain.
import { feedbackSources } from '../../audio/routing.js';
import { gainToFader } from '../../util.js';
import { dedicatedInsert, mixerSources } from '../../mixersources.js';
import { MIX_ROLES } from './styles.js';
import { roleOf } from './roles.js';
import { defaultEffectParams, compressorMakeupDb } from '../../audio/effects.js';

/**
 * The role plans were tuned when the compressor still added Web Audio's automatic makeup on top of its own; the
 * effect now removes that, so the plans state it explicitly to keep the same levels.
 */
const comp = (c) => ({ ...c, gain: Math.round((c.gain + compressorMakeupDb(c.threshold, 6, c.ratio)) * 10) / 10 });

/** How wet each style likes its mix: reverb amount, hall size (s) and delay amount. */
const SPACE = {
  ambient: { rev: 1.7, size: 5.5, del: 1.2 }, lofi: { rev: 1.1, size: 2.6, del: 0.8 }, hiphop: { rev: 0.9, size: 1.9, del: 0.9 },
  techno: { rev: 0.8, size: 2.2, del: 1.1 }, trance: { rev: 1.2, size: 3.4, del: 1.1 }, house: { rev: 0.9, size: 2.4, del: 0.9 },
  trap: { rev: 1, size: 2.8, del: 1 }, pop: { rev: 1, size: 2.2, del: 0.8 }, rock: { rev: 0.9, size: 1.8, del: 0.6 },
  dnb: { rev: 0.9, size: 2.4, del: 1 }, synthwave: { rev: 1.3, size: 3.2, del: 1.2 }, funk: { rev: 0.7, size: 1.6, del: 0.5 },
};
const DEFAULT_SPACE = { rev: 1, size: 2.4, del: 1 };

/** Send level (fader law) that gives a wet amount of `g` as a linear gain. */
const sendLevel = (g) => Math.round(gainToFader(Math.max(0.001, g)) * 1000) / 1000;

// Record the last values written by the planner. A changed parameter, bypass,
// moved/deleted effect, MIDI binding or automation clip gives the slot to the
// user. Old projects without these records are treated conservatively too.
function planState(m) {
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return m.autoMix = { effects: record(m.autoMix?.effects), sends: record(m.autoMix?.sends) };
}

function updateEffects(m, input, wanted) {
  const { effects } = planState(m);
  const pending = new Map(wanted);
  for (const [type, prev] of Object.entries(effects)) {
    const k = prev?.slot;
    const fx = m.fx[k];
    if (!Number.isInteger(k) || !fx?.auto || fx.compare || !fx.on || (fx.wet ?? 1) !== 1 || fx.type !== type ||
        input.slots.has(k) || JSON.stringify(fx.params) !== JSON.stringify(prev.params)) {
      pending.delete(type);
      continue;
    }
    if (!pending.has(type)) {
      m.fx[k] = null;
      delete effects[type];
    }
  }
  for (const [type, values] of pending) {
    const existing = effects[type]?.slot;
    if (existing == null && m.fx.some((fx) => fx?.type === type)) continue;
    const k = existing ?? m.fx.findIndex((fx) => !fx);
    if (k < 0) continue;
    const params = { ...defaultEffectParams(type), ...values };
    m.fx[k] = { type, params, on: true, auto: true };
    effects[type] = { slot: k, params: { ...params } };
  }
  return m.fx.filter((s) => s?.auto).map((s) => s.type);
}

function ensureBus(store, inputs, kind, name, params) {
  const { mixer } = store.project;
  let i = mixer.findIndex((m, k) => k > 0 && m.bus === kind);
  if (i < 0) {
    i = store.freeMixerTrack();
    if (!i) return null;
    const m = mixer[i];
    m.bus = kind;
    m.name = name;
  } else {
    const m = mixer[i], src = inputs[i];
    // A return might have become a submix, an instrument strip or a dry
    // route. Don't start sending more audio or put a deleted effect back.
    if (src.channels.length || src.pads.length || src.lanes.length || m.master === false ||
        m.bypass || m.mute || !m.fx.some((fx) => fx?.type === kind && fx.on)) return null;
  }
  const m = mixer[i];
  updateEffects(m, inputs[i], [[kind, params]]);
  return i;
}

function updateSend(store, input, i, dest, amount) {
  if (dest == null || input.sends.has(dest)) return;
  const m = store.project.mixer[i];
  const { sends } = m.autoMix;
  // Only change a route we created, at the level we left it. This catches
  // deleted sends as well as manually adjusted ones (including level zero).
  if (m.master === false || m.sends[dest] !== sends[dest]) return;
  if (amount > 0 && !feedbackSources(store.project.mixer, dest).has(i)) {
    sends[dest] = m.sends[dest] = sendLevel(amount);
  } else if (!amount) {
    delete sends[dest];
    delete m.sends[dest];
  }
}

function roleEffects(role, plan) {
  const effects = [];
  if (plan.hp > 0) effects.push(['filter', { mode: 'highpass', cutoff: plan.hp, res: 0.7 }]);
  if (plan.comp) effects.push(['compressor', comp(plan.comp)]);
  if (plan.width) effects.push(['stereo', { width: plan.width }]);
  if (role === 'pad') effects.push(['chorus', { rate: 0.4, depth: 0.45, mix: 0.28 }]);
  return effects;
}

/** Apply a starting mix once per dedicated insert. Shared paths stay intact. */
export function applyMixPlan(app, { style, bpm }) {
  const { store, engine } = app;
  const proj = store.project;
  const space = Object.hasOwn(SPACE, style) ? SPACE[style] : DEFAULT_SPACE;
  const touched = new Set([0]);

  // Give instruments priority when we don't have room for all the returns.
  const used = store.usedMixerTracks();
  let free = 1;
  for (const ch of proj.channels) {
    if (ch.mixer !== 0) continue;
    while (used.has(free)) free++;
    if (free >= proj.mixer.length) break;
    ch.mixer = free++;
    proj.mixer[ch.mixer].name = ch.name;
  }
  const inputs = mixerSources(proj);
  const rev = ensureBus(store, inputs, 'reverb', 'Reverb', { size: space.size, pre: 0.02, damp: 0.5, mix: 1 });
  let time = 45000 / Math.max(10, bpm);
  const sync = time > 2400 ? '1/32 dotted' : time > 1200 ? '1/16 dotted' : '1/8 dotted';
  while (time > 1200) time /= 2;
  const del = ensureBus(store, inputs, 'delay', 'Delay', { sync, time: Math.round(time), feedback: 0.38, tone: 3800, mix: 1 });
  if (rev) touched.add(rev);
  if (del) touched.add(del);

  const seen = new Map();
  const rows = [];
  for (const ch of proj.channels) {
    const role = roleOf(ch);
    const plan = MIX_ROLES[role] ?? MIX_ROLES.chords;
    const i = ch.mixer;
    const row = { channel: ch.id, name: ch.name, role, mixer: i };
    rows.push(row);
    if (!dedicatedInsert(proj, inputs, ch)) {
      row.note = i ? 'Kept a shared or grouped insert' : 'No free insert. Kept the master route.';
      continue;
    }
    const n = seen.get(role) ?? 0;
    seen.set(role, n + 1);
    const m = proj.mixer[i];
    if (!inputs[i].controls.has('vol') && m.vol > 0) m.vol = plan.vol;
    if (!inputs[i].controls.has('pan')) m.pan = Math.round((n % 2 === 0 ? 1 : -1) * plan.pan * 100) / 100;
    row.effects = updateEffects(m, inputs[i], roleEffects(role, plan));
    updateSend(store, inputs[i], i, rev, Math.min(0.6, plan.send[0] * space.rev));
    updateSend(store, inputs[i], i, del, Math.min(0.5, plan.send[1] * space.del));
    touched.add(i);
    row.fader = m.vol;
    row.pan = m.pan;
    if (Object.keys(m.sends).length) row.sends = { reverb: m.sends[rev] ?? 0, delay: m.sends[del] ?? 0 };
  }

  const master = updateEffects(proj.mixer[0], inputs[0], [
    ['compressor', comp({ threshold: -14, ratio: 2, attack: 0.03, release: 0.25, gain: 1.5 })],
    ['limiter', { ceiling: -1, release: 0.08, gain: 0 }],
  ]);
  for (const t of touched) engine.syncFx?.(t);
  store.emit('mixer');
  store.emit('mixerSelection');
  store.emit('channels');
  return { channels: rows, buses: { reverb: rev, delay: del }, master };
}
