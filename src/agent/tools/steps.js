import { MAX_STEP, checkStep } from '../../timeline.js';
import { paintSteps } from '../../stepedit.js';
import { paintGraph, stepBuckets, STEP_LANES } from '../../stepproperties.js';
import { channelOf, edit, fail, parsePitch, patternOf } from '../helpers.js';
import { PITCH, choice, int, num, obj, ref } from '../schema.js';

const properties = {
  pitch: PITCH,
  velocity: num('Step velocity', { minimum: STEP_LANES.v.min, maximum: 1 }),
  shift: num('Delay from the step boundary, in steps', { minimum: 0, maximum: 0.99 }),
  pan: num('Left to right', { minimum: -1, maximum: 1 }),
  fine: int('Pitch offset in cents', { minimum: -120, maximum: 120 }),
  modX: num('Mod X', { minimum: -1, maximum: 1 }),
  modY: num('Mod Y', { minimum: -1, maximum: 1 }),
};
const lanes = { pitch: 'p', velocity: 'v', modX: 'mx', modY: 'my' };
const value = (key, v) => key === 'pitch' ? parsePitch(v) : v;

export const editSteps = {
  name: 'edit_steps',
  title: 'Edit step properties',
  description: 'Edit one step or a half-open range [from, to) of a channel without replacing its pattern. By default only existing hits change, including muted hits. Set properties or ramp them across steps. Pitch transposes a chord by its lowest note and shift moves a roll by its earliest hit, preserving intervals within range. Values round to hundredths. Use apply_edits for several regions.',
  inputSchema: obj({
    channel: ref('Channel'), pattern: ref('Pattern'),
    from: int('First step (zero-based)', { minimum: 0, maximum: MAX_STEP - 1 }),
    to: int('Exclusive end (default from + 1)', { minimum: 1, maximum: MAX_STEP }),
    action: choice(['paint', 'mute', 'unmute', 'erase'], 'Optional. Paint fills rests and restores muted hits. Mute and unmute keep notes in place. Erase deletes all matching notes.'),
    set: obj(properties, [], 'Properties to set or start a ramp from'),
    rampTo: obj(properties, [], 'Final values on step to - 1. Each property must also be in set.'),
  }, ['channel', 'from']),
  annotations: { title: 'Edit step properties', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  run(a, { store }) {
    const pat = patternOf(store, a.pattern), ch = channelOf(store, a.channel);
    const { from, to = from + 1, action, set = {}, rampTo = {} } = a;
    if (to <= from) fail('to must be after from (the end is exclusive).');
    if (!action && !Object.keys(set).length) fail('Provide step properties in set or choose an action.');
    if (action === 'erase' && Object.keys(set).length) fail('Erase cannot set properties.');
    for (const key of Object.keys(rampTo)) {
      if (set[key] == null) fail(`rampTo.${key} needs a starting value in set.`);
      if (to === from + 1) fail('A ramp needs at least two steps.');
    }
    const changes = Object.entries(set).map(([key, v]) => ({
      lane: lanes[key] || key,
      start: { step: from, value: value(key, v) },
      end: { step: to - 1, value: value(key, rampTo[key] ?? v) },
    }));
    const list = pat.notes[ch.id] || [];
    let end = store.patternSteps(pat);
    let next;
    if (action === 'paint') {
      end = checkStep(Math.max(end, Math.ceil(to / store.barSteps) * store.barSteps));
      next = paintSteps(list, from, to - 1, true, ch.rootPitch);
    } else if (action === 'mute' || action === 'erase') {
      next = paintSteps(list, from, to - 1, false, ch.rootPitch, action === 'mute');
    }
    const columns = stepBuckets(next || list, from, to);
    let changed = !!next;
    edit(store, () => {
      if (next) pat.notes[ch.id] = next;
      if (action === 'unmute') for (const notes of columns.values()) for (const n of notes) {
        if (n.m) { delete n.m; changed = true; }
      }
      for (const change of changes) {
        paintGraph(columns, change.lane, change.start, change.end, () => { changed = true; }, end);
      }
      if (!changed) return;
      store.normalizePattern(pat);
      store.emit('notes');
      store.emit('patterns');
    });
    return {
      channel: ch.id, pattern: pat.id, from, to, changed, bars: pat.bars,
      occupiedSteps: columns.size, added: Math.max(0, (next || list).length - list.length), removed: Math.max(0, list.length - (next || list).length),
    };
  },
};
