import { COLOR, PITCH, arr, bool, choice, int, num, step, obj, ref, str } from '../schema.js';
import { channelOf, clamp01, edit, fail, noteIn, noteOut, parsePitch, patternOf, MAX_PITCH } from '../helpers.js';
import { editSteps } from './steps.js';
import { PAGE, readPage } from '../read.js';
import { noteTargets } from '../selection.js';
import { patternInfo } from '../describe.js';
import { noteBounds, quantizeNotes, rotateNotes, discardLengths, humanizeNotes, arpeggiate, strum, chop, flam, snapToScale, velocityRamp, articulate, limitRange, flipVertical, glue, quickLegato } from '../../notetools.js';
import { rng, SCALES } from '../music/theory.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const NOTE_FIELDS = {
  pitch: PITCH,
  start: step('Start in steps from the pattern start (4 steps = 1 quarter note)'),
  length: step('Positive length in steps (1 = a 16th note)'),
  velocity: num('0-1 (default 0.78)', { minimum: 0, maximum: 1 }),
  muted: bool('Note is muted'),
  pan: num('Per-note pan -1 (left) .. 1 (right), default 0', { minimum: -1, maximum: 1 }),
  fine: num('Per-note fine pitch in cents, -120..120, default 0', { minimum: -120, maximum: 120 }),
  modX: num('Per-note Mod X -1..1 (moves the filter cutoff up to 4 octaves), default 0', { minimum: -1, maximum: 1 }),
  modY: num('Per-note Mod Y -1..1 (filter resonance), default 0', { minimum: -1, maximum: 1 }),
  slide: bool('Slide note: instead of playing, it glides the notes already sounding on the channel to its pitch over its length'),
};
const NOTE = obj({
  index: int('Optional source index from get_pattern. Ignored when writing notes.', { minimum: 0 }),
  ...NOTE_FIELDS, name: str('Optional display name from get_pattern. Pitch determines the sound.'),
}, ['pitch', 'start', 'length']);
const EXPECTED = int('Optional exact number of notes to match before editing. Mismatches leave the project unchanged.', { minimum: 0 });

const FILTER = obj({
  indices: arr(int('Source index', { minimum: 0 }), 'Match exact notes by index from get_pattern with includeIndices. Pass expectedRevision to guard against changes.', { minItems: 1, maxItems: 10000 }),
  selection: str('Match every highlighted note using selectionRevision from get_selection. For apply_edits use indices instead.', { minLength: 1, maxLength: 128 }),
  from: step('Only notes starting at or after this step'),
  to: step('Only notes starting before this step'),
  at: step('Match a single start time, within a millionth of a step. Cannot be combined with from or to.'),
  pitch: PITCH,
  muted: bool('Match only muted or only unmuted notes'),
  slide: bool('Match only slide or only normal notes'),
  pitchMin: PITCH,
  pitchMax: PITCH,
}, [], 'Which notes to touch (default: all notes of the channel in that pattern)');

function matcher(a, app, pat, channel) {
  const targets = noteTargets(app, a, pat, channel);
  const f = a.filter;
  if (!f) return () => true;
  if (f.at !== undefined && (f.from !== undefined || f.to !== undefined)) fail('Use either at or a from/to range.');
  if (f.pitch !== undefined && (f.pitchMin !== undefined || f.pitchMax !== undefined)) fail('Use either pitch or a pitch range.');
  if (f.to <= f.from) fail('to must be after from.');
  const lo = f.pitchMin === undefined ? 0 : parsePitch(f.pitchMin);
  const hi = f.pitchMax === undefined ? MAX_PITCH : parsePitch(f.pitchMax);
  const pitch = f.pitch === undefined ? null : parsePitch(f.pitch);
  if (hi < lo) fail('pitchMax must be at least pitchMin.');
  return (n) => (!targets || targets.has(n)) && n.p >= lo && n.p <= hi && (pitch === null || n.p === pitch) &&
    (f.at === undefined || Math.abs(n.s - f.at) < 1e-6) &&
    (f.from === undefined || n.s >= f.from - 1e-6) && (f.to === undefined || n.s < f.to - 1e-6) &&
    (f.muted === undefined || f.muted === !!n.m) && (f.slide === undefined || f.slide === !!n.sl);
}

function checkCount(expected, actual) {
  if (expected !== undefined && actual !== expected) fail(`Expected ${expected} notes but matched ${actual}. Review the filter or read get_pattern again.`);
}

/** Parse the requested fields once. Leave every other property alone,
 * including unknown per-note fields in imported projects. */
function propertyPatch(set) {
  if (!set || !Object.keys(set).length) fail('properties needs at least one field in set.');
  const parsed = noteIn({ pitch: 60, start: 0, length: 1, ...set });
  const keys = { pitch: 'p', start: 's', length: 'l', velocity: 'v', muted: 'm', slide: 'sl', pan: 'pan', fine: 'fine', modX: 'mx', modY: 'my' };
  const fields = Object.keys(set).map((k) => keys[k]);
  return (n) => {
    for (const key of fields) {
      if (key in parsed) n[key] = parsed[key];
      else delete n[key];
    }
  };
}

/** Resolve the (channel, notes) pairs of a set_notes / add_notes call. */
function parts(store, a, what) {
  if (a.parts && (a.channel !== undefined || a.notes)) fail(`${what}: use either channel + notes, or parts`);
  const list = a.parts ?? [{ channel: a.channel, notes: a.notes }];
  const seen = new Set();
  return list.map((part, i) => {
    if (part.channel === undefined || !part.notes) fail(`${what}: ${a.parts ? `parts[${i}]` : 'the call'} needs channel and notes`);
    const ch = channelOf(store, part.channel);
    if (what === 'set_notes' && seen.has(ch.id)) fail(`Only specify channel "${ch.name}" once in set_notes.`);
    seen.add(ch.id);
    return { ch, notes: part.notes.map(noteIn) };
  });
}

const emitNotes = (store, pat) => { store.normalizePattern(pat); store.emit('notes'); store.emit('patterns'); };

const PARTS = arr(obj({ channel: ref('Channel'), notes: arr(NOTE, 'Notes') }, ['channel', 'notes']), 'Notes for several channels at once (instead of channel + notes)');

/** The piano-roll tools that replace notes (src/notetools.js). */
function replaceOp(a, sel) {
  switch (a.op) {
    case 'glue': return glue(sel);
    case 'flip_vertical': return flipVertical(sel);
    case 'arpeggiate': return arpeggiate(sel, { ...a.arp, seed: a.seed ?? 1 });
    case 'strum': return strum(sel, a.strum ?? {});
    case 'chop': return chop(sel, a.grid ?? 1);
    case 'flam': return flam(sel, { offset: a.steps ?? 0.25 });
    case 'snap_to_scale': {
      if (!a.scale) fail('snap_to_scale needs scale { root, name }');
      if (!Object.hasOwn(SCALES, a.scale.name)) fail(`Unknown scale "${a.scale.name}" — one of ${Object.keys(SCALES).join(', ')}`);
      const intervals = SCALES[a.scale.name];
      const root = typeof a.scale.root === 'string' && /^[A-Ga-g][#b♯♭]?$/.test(a.scale.root.trim()) ? `${a.scale.root.trim()}5` : a.scale.root;
      return snapToScale(sel, parsePitch(root) % 12, intervals);
    }
    case 'articulate': return articulate(sel, a.ratio ?? 0.5);
    case 'limit': {
      if (!a.range) fail('limit needs range { pitchMin, pitchMax }');
      const lo = parsePitch(a.range.pitchMin);
      const hi = parsePitch(a.range.pitchMax);
      if (hi - lo < 11) fail('limit: the range must span at least an octave');
      return limitRange(sel, lo, hi);
    }
    case 'velocity_ramp': {
      const v = a.velocity ?? {};
      return velocityRamp(sel, v.from ?? 0.2, v.to ?? 1);
    }
    default: return sel;
  }
}

export const tools = [
  {
    name: 'get_pattern',
    title: 'Get pattern',
    description: 'Read notes in channel rack order, then by start time and pitch. Defaults to the selected pattern. Filter by channel or note start in [from, to). Use limit and page.nextOffset to read large patterns.',
    inputSchema: obj({
      pattern: ref('Pattern'), channel: ref('Channel'), ...PAGE,
      includeIndices: bool('Include each note’s zero-based source index for precise edits and set_selection. Indices are local to the channel and pattern at this revision.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Get pattern' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const only = a.channel === undefined ? null : channelOf(store, a.channel);
      const page = readPage(store, a);
      const channels = [];
      for (const ch of only ? [only] : store.project.channels) {
        const list = pat.notes[ch.id] ?? [];
        const matches = [];
        list.forEach((n, i) => { if (n.s >= page.from && n.s < page.to) matches.push(i); });
        const indices = page.take(matches, (x, y) => list[x].s - list[y].s || list[x].p - list[y].p);
        if (indices.length || only) {
          const notes = indices.map((index) => a.includeIndices ? { index, ...noteOut(list[index]) } : noteOut(list[index]));
          channels.push({ channel: ch.id, name: ch.name, notes });
        }
      }
      return { ...patternInfo(store, pat), ...page.meta(), channels };
    },
  },
  {
    name: 'add_pattern',
    title: 'Add pattern',
    description: 'Create an empty pattern and select it. 1 bar = 16 steps; patterns grow automatically when notes run past the end.',
    inputSchema: obj({ name: str('Pattern name (default "Pattern N")'), bars: int('Length in bars (default 1)', { minimum: 1, maximum: 256 }), color: COLOR }),
    annotations: { ...WRITE, title: 'Add pattern' },
    run(a, app) {
      const { store } = app;
      return edit(store, () => {
        const pat = store.addPattern(a.name?.trim() || undefined);
        if (a.bars) pat.bars = a.bars;
        if (a.color) pat.color = a.color;
        store.emit('patterns');
        return patternInfo(store, pat);
      });
    },
  },
  {
    name: 'update_pattern',
    title: 'Update pattern',
    description: 'Rename, recolour or resize a pattern. Only the fields you pass change. A pattern never becomes shorter than its last note.',
    inputSchema: obj({ pattern: ref('Pattern'), name: str('New name'), color: COLOR, bars: int('Length in bars', { minimum: 1, maximum: 256 }) }, ['pattern']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update pattern' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      return edit(store, () => {
        if (a.name !== undefined) pat.name = a.name.trim() || pat.name;
        if (a.color) pat.color = a.color;
        if (a.bars) { pat.bars = a.bars; store.normalizePattern(pat); }
        store.emit('notes');
        store.emit('patterns');
        store.emit('selection');
        return patternInfo(store, pat);
      });
    },
  },
  {
    name: 'pattern_action',
    title: 'Pattern action',
    description: 'Pattern housekeeping: "select" (make it the current pattern), "clone", "remove" (also removes its playlist clips; the last pattern cannot be removed), "clear" (delete all its notes).',
    inputSchema: obj({ pattern: ref('Pattern'), action: choice(['select', 'clone', 'remove', 'clear'], 'What to do') }, ['pattern', 'action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Pattern action' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      return edit(store, () => {
        switch (a.action) {
          case 'select': store.selectPattern(pat.id); return { selected: pat.id };
          case 'clone': return patternInfo(store, store.clonePattern(pat.id));
          case 'remove':
            if (!store.removePattern(pat.id)) fail('A project needs at least one pattern');
            return { removed: pat.id, patterns: store.project.patterns.map((p) => p.id) };
          case 'clear': pat.notes = {}; store.emit('notes'); return patternInfo(store, pat);
          default: return fail(`Unknown action ${a.action}`);
        }
      });
    },
  },
  {
    name: 'set_notes',
    title: 'Set notes',
    description: 'REPLACE all notes of a channel in a pattern with the given list (an empty list clears the channel). Best for writing a part from scratch or rewriting one after get_pattern. A step is one sixteenth note (16 steps per bar in 4/4). Pitch is a number or a name like "C5" (MIDI 60 = C5). For drum kits the pitch is the kit key (see list_catalog drum_kits); for single-piece drum channels any pitch triggers the piece (use 60). Pass `parts` to write several channels in one call. Defaults to the selected pattern.',
    inputSchema: obj({ pattern: ref('Pattern'), channel: ref('Channel'), notes: arr(NOTE, 'The complete note list'), parts: PARTS }),
    annotations: { ...WRITE, destructiveHint: true, idempotentHint: true, title: 'Set notes' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const work = parts(store, a, 'set_notes');
      edit(store, () => { for (const { ch, notes } of work) pat.notes[ch.id] = notes; emitNotes(store, pat); });
      return { pattern: pat.id, bars: pat.bars, written: work.map(({ ch, notes }) => ({ channel: ch.id, notes: notes.length })) };
    },
  },
  {
    name: 'add_notes',
    title: 'Add notes',
    description: 'ADD notes to a channel in a pattern, keeping the existing ones. Same note format as set_notes. Defaults to the selected pattern. Pass `parts` for several channels at once.',
    inputSchema: obj({ pattern: ref('Pattern'), channel: ref('Channel'), notes: arr(NOTE, 'Notes to add'), parts: PARTS }),
    annotations: { ...WRITE, title: 'Add notes' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const work = parts(store, a, 'add_notes');
      edit(store, () => { for (const { ch, notes } of work) for (const n of notes) store.notesOf(pat, ch.id).push(n); emitNotes(store, pat); });
      return { pattern: pat.id, bars: pat.bars, added: work.map(({ ch, notes }) => ({ channel: ch.id, notes: notes.length })) };
    },
  },
  {
    name: 'set_steps',
    title: 'Set step grid',
    description: 'Step-sequencer style input: replace a channel\'s notes in a pattern with a grid string, one character per 16th-note step. "x" = hit, "X" = accent, "o" = ghost note, "." or "-" = rest; spaces and "|" are ignored, so "x...|x...|x...|x..." is one bar in 4/4. Hits use `pitch` (default C5 / the channel\'s root note) and last one step. The pattern grows to fit the grid.',
    inputSchema: obj({ pattern: ref('Pattern'), channel: ref('Channel'), grid: str('e.g. "x...x...x...x..." (16 steps per bar in 4/4)'), pitch: PITCH }, ['channel', 'grid']),
    annotations: { ...WRITE, destructiveHint: true, idempotentHint: true, title: 'Set step grid' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const ch = channelOf(store, a.channel);
      const cells = [...a.grid].filter((c) => !/[\s|]/.test(c));
      if (cells.length > 65536) fail('A step grid can contain at most 65536 steps.');
      const bad = cells.find((c) => !'xXo.-'.includes(c));
      if (bad) fail(`Grid character "${bad}" is not allowed — use x X o . -`);
      const pitch = a.pitch === undefined ? (ch.rootPitch ?? 60) : parsePitch(a.pitch);
      const vel = { x: 0.78, X: 0.98, o: 0.4 };
      edit(store, () => {
        pat.bars = Math.max(pat.bars, Math.ceil(cells.length / store.barSteps));
        pat.notes[ch.id] = cells.flatMap((c, s) => (vel[c] ? [{ p: pitch, s, l: 1, v: vel[c] }] : []));
        emitNotes(store, pat);
      });
      return { pattern: pat.id, channel: ch.id, steps: cells.length, hits: pat.notes[ch.id].length, bars: pat.bars };
    },
  },
  editSteps,
  {
    name: 'remove_notes',
    title: 'Remove notes',
    description: 'Delete notes of a channel in a pattern: those matching `filter` (start range / pitch range), or every note when all is true.',
    inputSchema: obj({ pattern: ref('Pattern'), channel: ref('Channel'), filter: FILTER, expectedCount: EXPECTED, expectedRevision: PAGE.expectedRevision, all: bool('Delete every note of the channel (required when no filter is given)') }, ['channel']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Remove notes' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const ch = channelOf(store, a.channel);
      if (a.all && a.filter) fail('Use either a filter or all, never both.');
      if (!a.all && (!a.filter || !Object.keys(a.filter).length)) fail('Pass a non-empty filter, or all: true to delete every note of the channel');
      const hit = matcher(a, app, pat, ch.id);
      const list = pat.notes[ch.id] || [];
      const kept = list.filter((n) => !hit(n));
      const removed = list.length - kept.length;
      checkCount(a.expectedCount, removed);
      if (removed) edit(store, () => { pat.notes[ch.id] = kept; emitNotes(store, pat); });
      return { removed, remaining: kept.length };
    },
  },
  {
    name: 'transform_notes',
    title: 'Transform notes',
    description: 'Piano-roll style bulk edit of a channel\'s notes (optionally only those matching `filter`). op: "properties" (edit only fields in set, including individual chord voices using filter.at and filter.pitch), "transpose" (semitones), "shift" (steps, may be negative), "rotate" (shift starts by steps with wrapping inside each bar), "discard_lengths" (shorten gates to grid), "quantize" (grid in steps, optional strength, swing and startsOnly), "legato" (each note lasts until the next start), "glue" (join touching or overlapping notes of one pitch), "flip_vertical" (mirror pitches), "velocity" (set / scale / add), "humanize" (random timing and velocity jitter), "duplicate" (copy the notes right after themselves, or `steps` later), "reverse" (mirror in time), "mute" / "unmute"; and the piano-roll tools: "arpeggiate" (chords → runs; arp options), "strum" (spread chord notes; strum options), "chop" (cut into `grid`-step pieces), "flam" (grace note before each note), "snap_to_scale" (move off-scale pitches to the nearest note of `scale`), "articulate" (length = `ratio` of the gap to the next note), "limit" (fold into pitchMin..pitchMax of `range` by octaves), "velocity_ramp" (fade velocities from `velocity.from` to `velocity.to`).',
    inputSchema: obj({
      pattern: ref('Pattern'),
      channel: ref('Channel'),
      op: choice(['properties', 'transpose', 'shift', 'rotate', 'discard_lengths', 'quantize', 'legato', 'glue', 'flip_vertical', 'velocity', 'humanize', 'duplicate', 'reverse', 'mute', 'unmute',
        'arpeggiate', 'strum', 'chop', 'flam', 'snap_to_scale', 'articulate', 'limit', 'velocity_ramp'], 'The operation'),
      filter: FILTER,
      expectedCount: EXPECTED,
      expectedRevision: PAGE.expectedRevision,
      set: obj(NOTE_FIELDS, [], 'properties: change only these fields. Set optional controls to zero or flags to false to reset them.'),
      semitones: int('transpose: amount (12 = an octave)'),
      steps: num('shift or rotate: amount in steps; duplicate: offset (default: the notes\' own span, rounded up to a whole step)'),
      grid: step('quantize, chop or discard_lengths: grid size in steps (1 = 16th, 2 = 8th, 4 = quarter; default 1)', { minimum: 0.0625 }),
      startsOnly: bool('quantize: only move starts'),
      strength: num('quantize: fraction of the distance to the grid (default 1)', { minimum: 0, maximum: 1 }),
      swing: num('quantize: delay every other grid line in fractions of one division (default 0, independent of project swing)', { minimum: 0, maximum: 0.95 }),
      velocity: obj({ set: num('Set every velocity', { minimum: 0, maximum: 1 }), scale: num('Multiply velocities', { minimum: 0 }), add: num('Add to velocities', { minimum: -1, maximum: 1 }), from: num('velocity_ramp: first velocity', { minimum: 0, maximum: 1 }), to: num('velocity_ramp: last velocity', { minimum: 0, maximum: 1 }) }, [], 'velocity op: exactly one of set / scale / add; velocity_ramp: from / to'),
      seed: int('Random seed for humanize and arpeggiate (default 1). Change it for another take.', { minimum: 1, maximum: 1000000 }),
      humanize: obj({ timing: step('Max start offset in steps (default 0.06)'), velocity: num('Max velocity change (default 0.1)', { minimum: 0, maximum: 1 }), pan: num('Max panning change (default 0)', { minimum: 0, maximum: 1 }) }),
      arp: obj({
        rate: step('Steps between arp notes (1 = 16ths, 2 = 8ths, 4/3 = 8th triplets; default 1)', { minimum: 0.125 }),
        pattern: choice(['up', 'down', 'updown', 'downup', 'random'], 'Direction (default up)'),
        gate: num('Note length as a fraction of rate (default 0.9)', { minimum: 0.05, maximum: 1 }),
        octaves: int('Octaves to span (default 1)', { minimum: 1, maximum: 4 }),
      }),
      strum: obj({
        spread: step('Steps from the first to the last chord note (default 0.5)'),
        direction: choice(['up', 'down'], 'up = lowest note first (default)'),
        taper: num('Velocity drop across the strum, 0-1 (default 0)', { minimum: 0, maximum: 1 }),
      }),
      scale: obj({ root: PITCH, name: str(`Scale name: ${Object.keys(SCALES).join(', ')}`) }, ['root', 'name'], 'snap_to_scale: the scale (root as a note name like "C" or "F#5", any octave)'),
      ratio: num('articulate: length as a fraction of the gap to the next note (0.5 = staccato)', { minimum: 0.05, maximum: 1 }),
      range: obj({ pitchMin: PITCH, pitchMax: PITCH }, ['pitchMin', 'pitchMax'], 'limit: the pitch range (at least an octave)'),
    }, ['channel', 'op']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Transform notes' },
    run(a, app) {
      const { store } = app;
      const pat = patternOf(store, a.pattern);
      const ch = channelOf(store, a.channel);
      let list = pat.notes[ch.id] || [];
      const hit = matcher(a, app, pat, ch.id);
      const patch = a.op === 'properties' ? propertyPatch(a.set) : null;
      let sel = list.filter(hit);
      checkCount(a.expectedCount, sel.length);
      if (!sel.length) return { changed: 0, note: 'No notes matched' };
      edit(store, () => {
        switch (a.op) {
          case 'properties':
            for (const n of sel) patch(n);
            break;
          case 'transpose': {
            if (a.semitones === undefined) fail('transpose needs semitones');
            const { low, high } = noteBounds(sel);
            if (low + a.semitones < 0 || high + a.semitones > MAX_PITCH) fail(`Transposing by ${a.semitones} would leave the piano roll range (0-${MAX_PITCH})`);
            for (const n of sel) n.p += a.semitones;
            break;
          }
          case 'shift': {
            if (a.steps === undefined) fail('shift needs steps');
            if (noteBounds(sel).start + a.steps < 0) fail('Shifting that far would move notes before the start of the pattern');
            for (const n of sel) n.s += a.steps;
            break;
          }
          case 'rotate':
            if (a.steps === undefined) fail('rotate needs steps');
            rotateNotes(sel, a.steps, store.barSteps);
            break;
          case 'discard_lengths':
            discardLengths(sel, a.grid ?? 1);
            break;
          case 'quantize':
            quantizeNotes(sel, a.grid ?? 1, a);
            break;
          case 'legato':
            quickLegato(sel);
            break;
          case 'velocity': {
            const v = a.velocity ?? fail('velocity needs { set | scale | add }');
            if (Object.keys(v).length !== 1 || !['set', 'scale', 'add'].some((k) => v[k] !== undefined)) fail('velocity takes exactly one of set, scale, add');
            for (const n of sel) n.v = clamp01(v.set ?? (v.scale !== undefined ? n.v * v.scale : n.v + v.add));
            break;
          }
          case 'humanize':
            humanizeNotes(sel, rng(a.seed ?? 1).next, a.humanize);
            break;
          case 'duplicate': {
            const { start: min, end: max } = noteBounds(sel);
            const offset = a.steps ?? Math.max(1, Math.ceil(max - min - 1e-6));
            for (const n of sel) list.push({ ...n, s: n.s + offset });
            break;
          }
          case 'reverse': {
            const { start, end } = noteBounds(sel);
            for (const n of sel) n.s = start + (end - (n.s + n.l));
            break;
          }
          case 'mute': case 'unmute':
            for (const n of sel) { if (a.op === 'mute') n.m = true; else delete n.m; }
            break;
          case 'glue': case 'flip_vertical': case 'arpeggiate': case 'strum': case 'chop': case 'flam': case 'snap_to_scale': case 'articulate': case 'limit': case 'velocity_ramp': {
            const made = replaceOp(a, sel);
            const drop = new Set(sel);
            const kept = list.filter((n) => !drop.has(n));
            list = kept.concat(made);
            sel = made;
            break;
          }
          default:
            fail(`Unknown op ${a.op}`);
        }
        pat.notes[ch.id] = list;
        emitNotes(store, pat);
      });
      return { changed: sel.length, bars: pat.bars, notes: sel.slice(0, 20).map(noteOut) };
    },
  },
];
