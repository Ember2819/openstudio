import { MIXER_TRACKS, PLAYLIST_TRACKS } from '../../limits.js';
import { COLOR, arr, bool, choice, int, num, step, obj, str } from '../schema.js';
import { automationOf, channelOf, edit, fail, mixerTrackOf } from '../helpers.js';
import { PAGE, readPage } from '../read.js';
import { projectRevision } from '../revision.js';
import { CURVES, curveAt, isPeriodic, pointIndex } from '../../automationcurve.js';
import { MIN_LENGTH, applyCurve, insertPoint, invertPoints, movePoints, removePoints, setLevels, shapePoint, shapePoints, stretchCurve, flatCurve } from '../../automationedit.js';
import { resizeAutomation, automationName, describeTarget, readTarget, targetRange, targetValid, normToValue, valueToNorm } from '../../automation.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const TARGET = obj({
  kind: choice(['mixer', 'channel', 'fx', 'slotMix', 'send', 'chparam', 'tempo'], 'What is automated'),
  to: int('send: destination insert', { minimum: 1, maximum: MIXER_TRACKS - 1 }),
  track: int('mixer, send, slotMix or fx source track', { minimum: 0, maximum: MIXER_TRACKS - 1 }),
  slot: int('fx or slotMix: effect slot', { minimum: 0, maximum: 9 }),
  id: int('channel / chparam: channel id'),
  param: choice(['vol', 'pan'], 'mixer / channel: which control'),
  key: str('fx / chparam: parameter key (list_catalog kinds "effects" and "channel_params")'),
}, ['kind'], 'Automation target. mixer: {kind,track,param}; channel: {kind,id,param}; fx: {kind,track,slot,key}; slotMix: {kind,track,slot}; send: {kind,track,to}; chparam: {kind,id,key}; tempo: {kind} (40-240 BPM; the song keeps the last automated tempo after a clip ends). See list_catalog automation_targets.');

const SHAPE = {
  curve: choice(CURVES, 'Shape of the segment starting here (default linear)'),
  tension: num('Bend linear, smooth or sine motion toward the start (+) or end (−). Zero resets the bend.', { minimum: -1, maximum: 1 }),
  cycles: int('Divisions for stairs and smoothStairs or peaks for pulse and wave (default 4)', { minimum: 2, maximum: 32 }),
};
const POINT = obj({
  step: step('Position in steps from the start of the clip'),
  value: num('Value in the target\'s real units (e.g. 0.8 for a mixer fader, Hz for a cutoff); clamped to the target\'s range'),
  ...SHAPE,
}, ['step', 'value']);

/** Validate a target descriptor and return a clean copy. */
function checkTarget(store, t) {
  const need = (...keys) => { for (const k of keys) if (t[k] === undefined) fail(`${t.kind} targets need ${keys.join(', ')}`); };
  let clean;
  switch (t.kind) {
    case 'mixer': need('track', 'param'); mixerTrackOf(store, t.track); clean = { kind: 'mixer', track: t.track, param: t.param }; break;
    case 'channel': need('id', 'param'); channelOf(store, t.id); clean = { kind: 'channel', id: t.id, param: t.param }; break;
    case 'send': need('track', 'to'); clean = { kind: t.kind, track: t.track, to: t.to }; break;
    case 'slotMix': need('track', 'slot'); clean = { kind: t.kind, track: t.track, slot: t.slot }; break;
    case 'fx': need('track', 'slot', 'key'); clean = { kind: 'fx', track: t.track, slot: t.slot, key: t.key }; break;
    case 'tempo': clean = { kind: 'tempo' }; break;
    default: need('id', 'key'); clean = { kind: 'chparam', id: t.id, key: t.key };
  }
  if (!targetValid(store, clean)) fail(`That ${clean.kind} target does not exist or is not automatable (for fx: is there an effect in that slot, and is the key right?)`);
  return clean;
}

function toPoints(store, target, points, len) {
  const sorted = [...points].sort((a, b) => a.step - b.step).map((p) => {
    if (p.step > len + 1e-6) fail(`Point at step ${p.step} is past the end of the automation (length ${len}) — increase length`);
    return shapePoint({ x: Math.min(len, p.step), y: valueToNorm(store, target, p.value) }, p);
  });
  return sorted.length === 1 ? flatCurve({ len }, sorted[0].y).points : sorted;
}

function describe(store, a, args = {}) {
  const page = readPage(store, args);
  const start = pointIndex(a.points, page.from, true) + 1;
  const until = pointIndex(a.points, page.to, true) + 1;
  const { first, end } = page.sortedRange(start, until);
  const value = (n) => Number(normToValue(store, a.target, n).toPrecision(15));
  return {
    id: a.id, name: automationName(store, a), color: a.color, target: a.target, length: a.len,
    range: targetRange(store, a.target), pointCount: a.points.length, ...page.meta(),
    points: a.points.slice(first, end).map((p, i) => ({
      index: first + i, step: p.x, value: value(p.y), normalized: p.y, curve: p.curve || 'linear',
      ...(p.tension ? { tension: p.tension } : {}), ...(isPeriodic(p.curve) ? { cycles: p.cycles ?? 4 } : {}),
      ...(p.window ? { window: p.window } : {}),
    })),
    ...(args.at ? { samples: args.at.map((step) => {
      const normalized = curveAt(a.points, step);
      return { step, value: value(normalized), normalized };
    }) } : {}),
    clips: store.project.playlist.clips.filter((c) => c.type === 'auto' && c.autoId === a.id).map((c) => ({
      id: c.id, track: c.track, start: c.start, length: c.len, offset: c.offset || 0,
      muted: !!c.mute, trackMuted: !!store.project.playlist.tracks[c.track]?.mute,
    })),
  };
}

const fields = {
  insert: ['step', 'value', 'curve', 'tension', 'cycles'], set: ['indices', 'value', 'curve', 'tension', 'cycles'],
  move: ['indices', 'deltaSteps', 'deltaLevel', 'slide'], remove: ['indices'],
  invert: ['indices'], stretch: ['length'], flatten: ['value'],
};

function plan(store, auto, args) {
  const { action, expectedPoints, indices, step, value, curve, tension, cycles } = args;
  for (const key of Object.keys(args)) {
    if (!['id', 'action', 'expectedRevision', 'expectedPoints'].includes(key) && !fields[action].includes(key))
      fail(`The ${action} action does not use ${key}.`);
  }
  if (expectedPoints != null && expectedPoints !== auto.points.length)
    fail(`Expected ${expectedPoints} points, found ${auto.points.length}. Read the curve again.`);
  if (!indices && ['move', 'set', 'remove'].includes(action)) fail('Select points with indices from get_automation.');
  const hasShape = curve != null || tension != null || cycles != null;
  const shape = { curve, tension, cycles };
  if (value != null && !targetValid(store, auto.target)) fail('This control is unavailable. Choose a connected curve to set real values.');
  const y = value == null ? null : valueToNorm(store, auto.target, value);
  switch (action) {
    case 'insert':
      if (step == null) fail('Provide the position to insert in step.');
      if (hasShape && y == null) fail('Include value when setting a shape. Omit both to insert on the curve.');
      return insertPoint(auto, step, y, shape);
    case 'set': {
      if (y == null && !hasShape) fail('Set a value or a segment shape.');
      const draft = y == null ? auto : setLevels(auto, indices, y);
      return hasShape ? shapePoints(draft, indices, shape) : draft;
    }
    case 'move': {
      if (args.deltaSteps == null && args.deltaLevel == null) fail('Move points with deltaSteps or deltaLevel.');
      const draft = movePoints(auto, indices, args.deltaSteps ?? 0, args.deltaLevel ?? 0, args.slide);
      if (Math.abs(draft.dx - (args.deltaSteps ?? 0)) > 1e-6 || Math.abs(draft.dy - (args.deltaLevel ?? 0)) > 1e-9)
        fail('This move would cross a neighbour or exceed the automation range. Use a smaller change or slide the following points.');
      return draft;
    }
    case 'remove': return removePoints(auto, indices);
    case 'invert': return invertPoints(auto, indices ?? auto.points.keys());
    case 'stretch':
      if (args.length == null) fail('Provide a new length in steps.');
      return stretchCurve(auto, args.length);
    case 'flatten': return flatCurve(auto, y ?? auto.points[0].y);
  }
}

export const tools = [
  {
    name: 'create_automation',
    title: 'Create automation',
    description: 'Automate a knob or fader over time (like right-click → Create automation clip). Creates the curve and places an automation clip in the playlist, where it only takes effect in song mode. Without `points` the curve is flat at the control\'s current value. Reference positions are steps (16 per bar in 4/4) from the clip start.',
    inputSchema: obj({
      target: TARGET,
      name: str('Name (default: describes the target)'),
      length: step('Curve length in steps (default one project bar)', { minimum: MIN_LENGTH }),
      points: arr(POINT, 'Curve points (at least 2 recommended)', { minItems: 1 }),
      track: int('Playlist track for the clip (default: first free)', { minimum: 0, maximum: PLAYLIST_TRACKS - 1 }),
      start: step('Clip start in steps (default 0)'),
      color: COLOR,
    }, ['target']),
    annotations: { ...WRITE, title: 'Create automation' },
    run(a, app) {
      const { store } = app;
      const target = checkTarget(store, a.target);
      const len = a.length ?? store.barSteps;
      const start = a.start ?? 0;
      const points = a.points ? toPoints(store, target, a.points, len) : null;
      const made = edit(store, () => {
        const auto = store.addAutomation({ name: a.name?.trim() || describeTarget(store, target), target, value: valueToNorm(store, target, readTarget(store, target)), len });
        if (!a.name?.trim()) auto.followTarget = true;
        if (points) auto.points = points;
        if (a.color) auto.color = a.color;
        const track = a.track ?? store.freePlaylistTracks(start, len)[0] ?? fail('No free playlist track. Choose another time or specify a track.');
        store.addClip({ type: 'auto', autoId: auto.id, track, start, len });
        return auto;
      });
      store.emit('playlist');
      return describe(store, made);
    },
  },
  {
    name: 'get_automation',
    title: 'Get automation',
    description: 'Read points, shapes, range and clip placements. Times are local steps. Filter points in [from, to) or use limit and offset. Indices stay absolute across pages. Pass at to evaluate interpolated values. Use edit_automation to retain trimmed segments (window).',
    inputSchema: obj({
      id: int('Automation id'), ...PAGE,
      at: arr(step('Local step, holding the last level after the end'), 'Additional positions to evaluate', { minItems: 1, maxItems: 1024 }),
    }, ['id']),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Get automation' },
    run: (a, app) => describe(app.store, automationOf(app.store, a.id), a),
  },
  {
    name: 'update_automation',
    title: 'Update automation',
    description: 'Rename an automation, change its length, or replace its curve (`points` replaces all points). Untrimmed clips matching the old length follow the new one. Shortening the curve keeps the value at the cut.',
    inputSchema: obj({
      id: int('Automation id'),
      name: str('New name'),
      length: step('New curve length in steps', { minimum: MIN_LENGTH }),
      points: arr(POINT, 'The complete new curve', { minItems: 1 }),
      color: COLOR,
    }, ['id']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update automation' },
    run(a, app) {
      const { store } = app;
      const auto = automationOf(store, a.id);
      const len = a.length ?? auto.len;
      const points = a.points ? toPoints(store, auto.target, a.points, len) : null;
      edit(store, () => {
        if (a.name?.trim()) { auto.name = a.name.trim(); delete auto.followTarget; }
        if (a.color) auto.color = a.color;
        resizeAutomation(store, auto, len);
        if (points) auto.points = points;
        store.emit('playlist');
      });
      return describe(store, auto);
    },
  },
  {
    name: 'edit_automation',
    title: 'Edit automation points',
    description: 'Edit a curve in place. Insert without value to split exactly, or supply a value for a new point. Set levels and outgoing shapes by zero-based index. Move a selection, remove, invert, flatten or stretch time. Use apply_edits for dry runs and multiple changes. Returns up to 256 points. Use get_automation to page through more.',
    inputSchema: obj({
      id: int('Automation id'),
      action: choice(Object.keys(fields), 'Operation on this curve'),
      indices: arr(int('Point index from get_automation', { minimum: 0 }), 'Required for set, move and remove. Invert defaults to all.', { minItems: 1, maxItems: 65536 }),
      step: step('Insert at this step from the start of the curve'),
      value: POINT.properties.value,
      ...SHAPE,
      deltaSteps: num('Move by this many steps, positive or negative'),
      deltaLevel: num('Move levels by a fraction of their full range', { minimum: -1, maximum: 1 }),
      slide: bool('Move all following points and the end in time with this selection'),
      length: step('Stretch the whole curve to this duration', { minimum: MIN_LENGTH }),
      expectedPoints: int('Require this total point count before editing', { minimum: 1 }),
      expectedRevision: PAGE.expectedRevision,
    }, ['id', 'action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Edit automation points' },
    run(args, { store }) {
      if (args.expectedRevision && projectRevision(store) !== args.expectedRevision) fail('Project revision mismatch. Read the curve again.');
      const auto = automationOf(store, args.id);
      const draft = plan(store, auto, args);
      edit(store, () => applyCurve(store, auto, draft));
      store.emit('playlist');
      return { ...describe(store, auto, { limit: 256 }), insertedIndex: draft.index };
    },
  },
  {
    name: 'remove_automation',
    title: 'Remove automation',
    description: 'Delete an automation and all playlist clips that use it.',
    inputSchema: obj({ id: int('Automation id') }, ['id']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Remove automation' },
    run(a, app) {
      const { store } = app;
      const auto = automationOf(store, a.id);
      store.removeAutomation(auto.id);
      return { removed: auto.id };
    },
  },
];
