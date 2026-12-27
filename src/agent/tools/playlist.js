import { MIXER_TRACKS, PLAYLIST_TRACKS } from '../../limits.js';
import { COLOR, arr, bool, choice, int, maybe, num, step, obj, ref, str } from '../schema.js';
import { automationOf, clipOf, edit, fail, guardRecording, patternOf, playlistTrackOf } from '../helpers.js';
import { PAGE, readPage } from '../read.js';
import { editTakes } from '../../takeedit.js';
import { projectRevision } from '../revision.js';
import { checkRevision, selectedClips } from '../selection.js';
import { clipInfo } from '../describe.js';
import { uniqueSources, markers, addMarker, removeMarker, markerRegions, renderableClips, splitByChannel, groupClips, ungroupClips, pruneGroups } from '../../playlistops.js';
import { movePlan, clipBounds, copyClips, sliceClip, slipOffset, trimClip } from '../../clipedit.js';
import { editTime, TIME_EDITS } from '../../timeedit.js';
import { MAX_STEP } from '../../timeline.js';
import { FADE_CURVES, FADE_KEYS, crossfade, crossfadePair, setFade } from '../../audio/clipfades.js';
import { applyTiming, retimeAudio, sourceRange } from '../../audio/cliprange.js';
import { MAX_CLIP_GAIN } from '../../audio/clipgain.js';
import { clipLevels } from '../../audio/clipnormalize.js';
import { audioEnd, automaticLayout } from '../../audio/crossfades.js';
import { TempoMap } from '../../tempo.js';
import { watchProject } from '../../projectio.js';

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const TRACK = int('Playlist track, 0 is the top track', { minimum: 0, maximum: PLAYLIST_TRACKS - 1 });

const TENSION = num('Curve bend from -1 (late) to 1 (early). Default 0.', { minimum: -1, maximum: 1 });
const AUDIO_FIELDS = {
  mixer: maybe(int('Audio clip output. 0 for master, null to follow the Playlist track (default).', { minimum: 0, maximum: MIXER_TRACKS - 1 })),
  pan: num('Audio clip pan from -1 (left) to 1 (right), 0 is center', { minimum: -1, maximum: 1 }),
  manualFades: bool('Exclude this clip from automatic crossfades, including when there are no fades.'),
  fadeInCurve: choice(FADE_CURVES, 'Fade-in shape'),
  fadeOutCurve: choice(FADE_CURVES, 'Fade-out shape'),
  fadeInTension: TENSION,
  fadeOutTension: TENSION,
  gain: num('Linear audio clip gain up to +36 dB, 1 = unchanged', { minimum: 0, maximum: MAX_CLIP_GAIN }),
  fadeIn: step('Audio clip fade-in length in steps (0 = none)'),
  fadeOut: step('Audio clip fade-out length in steps (0 = none)'),
  reverse: bool('Play the audio clip backwards'),
  pitch: num('Audio clip pitch shift in semitones, keeping its length (0 = none)', { minimum: -24, maximum: 24 }),
  stretch: { type: ['object', 'null'], description: 'Make an audio clip follow the project tempo: { mode: "stretch" (keep pitch) | "resample" (pitch follows), bpm: the loop\'s own tempo }, or null for off.', additionalProperties: false, properties: { mode: { type: 'string', enum: ['stretch', 'resample'] }, bpm: { type: 'number', minimum: 20, maximum: 400 } }, required: ['mode', 'bpm'] },
};

function applyAudioFields(clip, p) {
  if (p.mixer !== undefined) { if (p.mixer === null) delete clip.mixer; else clip.mixer = p.mixer; }
  if (p.pan !== undefined) { if (p.pan) clip.pan = p.pan; else delete clip.pan; }
  if (p.manualFades != null) { if (p.manualFades) clip.manualFades = true; else delete clip.manualFades; }
  if (p.gain !== undefined) clip.gain = p.gain;
  for (const key of FADE_KEYS) {
    const curve = key + 'Curve', tension = key + 'Tension';
    const duration = p[key] ?? clip[key];
    if ((p[curve] != null || p[tension] != null) && !(duration > 0)) fail(`Give a positive ${key} length to set its curve.`);
    if (p[key] != null || p[curve] != null || p[tension] != null) {
      setFade(clip, key, duration, p[curve], p[tension]);
    } else if (duration > clip.len) clip[key] = clip.len;
  }
  if (p.reverse !== undefined) { if (p.reverse) clip.reverse = true; else delete clip.reverse; }
  if (p.pitch !== undefined) { if (p.pitch) clip.pitch = p.pitch; else delete clip.pitch; }
  if (p.stretch !== undefined) { if (p.stretch) clip.stretch = { ...p.stretch }; else delete clip.stretch; }
}

const NEW_CLIP = obj({
  type: choice(['pattern', 'audio', 'automation'], 'What the clip plays'),
  pattern: ref('Pattern (for pattern clips)'),
  sample: int('Sample id from import_sample (for audio clips)'),
  automation: int('Automation id from create_automation (for automation clips)'),
  track: TRACK,
  start: step('Start in steps (16 per bar in 4/4)'),
  length: step('Length in steps (default: the pattern / sample / automation length)', { minimum: 0.000001 }),
  offset: step('Steps into the source where playback starts'),
  ...AUDIO_FIELDS,
}, ['type', 'track', 'start']);

const CLIP_PATCH = obj({
  id: int('Clip id'),
  track: TRACK,
  start: step('New start in steps'),
  length: step('New length in steps', { minimum: 0.000001 }),
  offset: step('Steps into the source where playback starts'),
  mute: bool('Mute the clip'),
  preserveSource: bool('When changing start or stretch on audio, keep the same recorded segment and fades. Omit length and offset. Default false.'),
  ...AUDIO_FIELDS,
}, ['id']);

export const tools = [
  {
    name: 'edit_time',
    title: 'Edit a song section',
    description: 'Insert a blank interval at start, delete the interval and close the gap, or duplicate its contents immediately after end. All playlist tracks and markers shift together. Positions are steps. The end is exclusive. Use apply_edits with dryRun to preview.',
    inputSchema: obj({
      action: choice(TIME_EDITS, 'Operation on the whole song'),
      start: step('First step of the range'),
      end: step('First step after the range'),
    }, ['action', 'start', 'end']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Edit a song section' },
    run({ action, start, end }, app) {
      guardRecording(app);
      return editTime(app.store, action, start, end);
    },
  },
  {
    name: 'markers',
    title: 'Time markers',
    description: 'Named time markers in the playlist ruler (verse, chorus, drop …). action "list"; "add" (step, name); "rename" (id, name); "remove" (id); "jump" (move the play position to marker id); "loop" (set and enable the loop region from marker id to the next marker or the song end).',
    inputSchema: obj({
      action: choice(['list', 'add', 'rename', 'remove', 'jump', 'loop'], 'What to do'),
      id: int('Marker id'),
      step: step('add: position in steps'),
      name: str('add / rename: the name'),
    }, ['action']),
    annotations: { ...WRITE, title: 'Time markers' },
    run(a, app) {
      const { store, transport } = app;
      const byId = () => store.project.markers.find((m) => m.id === a.id) ?? fail(a.id === undefined ? 'Pass the marker id' : `No marker with id ${a.id}`);
      switch (a.action) {
        case 'add':
          if (a.step === undefined) fail('add needs step');
          edit(store, () => { addMarker(store, a.step, a.name?.trim()); store.emit('playlist'); });
          break;
        case 'rename': { const m = byId(); if (!a.name?.trim()) fail('rename needs name'); edit(store, () => { m.name = a.name.trim(); delete m.section; store.emit('playlist'); }); break; }
        case 'remove': { const m = byId(); edit(store, () => { removeMarker(store, m.id); store.emit('playlist'); }); break; }
        case 'jump': transport.seek(byId().step); break;
        case 'loop': {
          const m = byId();
          const { loop } = markerRegions(store).find((r) => r.marker === m);
          if (!loop) fail('This marker is at the end of the timeline.');
          edit(store, () => { store.project.loop = loop; store.emit('loop'); });
          transport.setLoop(true);
          break;
        }
        default: break;
      }
      return { markers: markers(store), position: transport.position(), loop: store.project.loop };
    },
  },
  {
    name: 'get_playlist',
    title: 'Get playlist',
    description: 'List playlist clips (id, type, track, start, length in steps, source), sorted by track then start, and the used playlist tracks. Filter by track or overlap with [from, to). Use limit and page.nextOffset to read large playlists.',
    inputSchema: obj({ track: TRACK, ...PAGE }),
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Get playlist' },
    run(a, app) {
      const { store } = app;
      const page = readPage(store, a);
      const used = new Set();
      const matches = store.project.playlist.clips.filter((c) => {
        used.add(c.track);
        return (a.track === undefined || c.track === a.track) && c.start + c.len > page.from && c.start < page.to;
      });
      const layout = automaticLayout(store);
      const clips = page.take(matches, (x, y) => x.track - y.track || x.start - y.start).map((c) => {
        const shown = layout?.effective.get(c);
        return shown ? { ...clipInfo(shown), automaticFades: Object.keys(layout.automatic.get(c)) } : clipInfo(c);
      });
      const tracks = store.project.playlist.tracks
        .map((t, i) => ({ track: i, name: t.name, mute: t.mute, solo: !!t.solo, mixer: t.mixer, color: t.color }))
        .filter((t) => used.has(t.track) || t.mute || t.solo || t.mixer || t.color || t.name !== `Track ${t.track + 1}`);
      const end = store.playlistEndStep();
      return { endStep: end, endBar: end / store.barSteps, autoCrossfades: !!store.project.playlist.autoCrossfades, tracks, clips, ...page.meta() };
    },
  },
  {
    name: 'add_clips',
    title: 'Add clips',
    description: 'Place clips on the playlist: pattern clips (play a pattern), audio clips (play an imported sample) and automation clips. Positions are in steps (16 per bar in 4/4). Returns the new clip ids. Only plays in song mode (set_project mode "song").',
    inputSchema: obj({ clips: arr(NEW_CLIP, 'Clips to place', { minItems: 1, maxItems: 500 }) }, ['clips']),
    annotations: { ...WRITE, title: 'Add clips' },
    async run(a, app) {
      const { store, engine } = app;
      // resolve everything first (audio needs decoding) so a bad entry changes nothing
      const unchanged = a.clips.some((c) => c.type === 'audio') && watchProject(store);
      const planned = [];
      const lengths = new Map();
      for (const [i, c] of a.clips.entries()) {
        playlistTrackOf(store, c.track);
        const at = `clips[${i}]`;
        for (const [field, type] of Object.entries({ pattern: 'pattern', sample: 'audio', automation: 'automation' })) {
          if (c[field] !== undefined && c.type !== type) fail(`${at}.${field} is for ${type} clips only.`);
        }
        if (c.type !== 'audio') {
          for (const key of Object.keys(AUDIO_FIELDS)) if (c[key] !== undefined) fail(`${at}.${key} is for audio clips only.`);
        }
        if (c.type === 'pattern') {
          if (c.pattern === undefined) fail(`${at}: pattern clips need pattern`);
          const pat = patternOf(store, c.pattern);
          planned.push({ type: 'pattern', pat: pat.id, len: store.patternSteps(pat) });
        } else if (c.type === 'audio') {
          if (!store.samples.has(c.sample)) fail(`${at}: no sample with id ${c.sample} — use import_sample`);
          const buf = await engine.ensureSample(c.sample);
          app.signal?.throwIfAborted();
          if (!buf) fail(`${at}: sample ${c.sample} could not be decoded`);
          if (c.length == null) lengths.set(i, buf.duration);
          planned.push({ type: 'audio', sampleId: c.sample, len: 1e-6 });
        } else {
          if (c.automation === undefined) fail(`${at}: automation clips need automation`);
          planned.push({ type: 'auto', autoId: automationOf(store, c.automation).id, len: automationOf(store, c.automation).len });
        }
      }
      if (unchanged && !unchanged()) fail('The project changed while decoding clips. Try again.');
      const made = edit(store, () => {
        const added = a.clips.map((c, i) => {
          const p = planned[i];
          return store.addClip({ ...p, track: c.track, start: c.start, len: c.length ?? p.len, offset: c.offset ?? 0 });
        });
        // Include tempo automation placed by this call, regardless of input order.
        const map = new TempoMap(store, 'song');
        for (const [i, duration] of lengths) {
          const clip = added[i];
          const sourceTempo = a.clips[i].stretch?.bpm;
          const consumed = sourceTempo ? clip.offset * 15 / sourceTempo : map.timeAt(clip.start) - map.timeAt(clip.start - clip.offset);
          if (!(consumed < duration)) fail(`clips[${i}].offset starts beyond the recording.`);
          clip.len = sourceTempo ? Math.max(1e-6, duration * sourceTempo / 15 - clip.offset)
            : map.stepsForDuration(clip.start, duration, clip.offset);
        }
        added.forEach((clip, i) => { if (clip.type === 'audio') applyAudioFields(clip, a.clips[i]); });
        return added.map(clipInfo);
      });
      store.emit('playlist');
      return { added: made, endStep: store.playlistEndStep() };
    },
  },
  {
    name: 'update_clips',
    title: 'Update clips',
    description: 'Move, resize, offset or mute existing clips, and set audio clips\' output, pan, gain, fades and reverse. Each entry names a clip id and the fields to change.',
    inputSchema: obj({ expectedRevision: PAGE.expectedRevision, clips: arr(CLIP_PATCH, 'Clip changes', { minItems: 1, maxItems: 500 }) }, ['clips']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update clips' },
    run(a, app) {
      const { store } = app;
      checkRevision(store, a.expectedRevision);
      const targets = a.clips.map((p) => ({ p, clip: clipOf(store, p.id) }));
      const seen = new Set();
      for (const { p, clip } of targets) {
        if (seen.has(p.id)) fail(`Only specify clip ${p.id} once in update_clips.`);
        seen.add(p.id);
        if (p.track !== undefined) playlistTrackOf(store, p.track);
        if (p.preserveSource && (p.length !== undefined || p.offset !== undefined)) fail('Omit length and offset with preserveSource.');
        if (clip.type !== 'audio') {
          for (const key of [...Object.keys(AUDIO_FIELDS), 'preserveSource']) {
            if (p[key] !== undefined) fail(`${key} is only available on audio clips.`);
          }
        }
      }
      const map = new TempoMap(store, 'song');
      for (const target of targets) {
        const { p, clip } = target;
        if (p.preserveSource) target.range = sourceRange(clip, map);
      }
      edit(store, () => {
        for (const { p, clip } of targets) {
          if (p.track !== undefined) clip.track = p.track;
          if (p.start !== undefined) clip.start = p.start;
          if (p.length !== undefined) clip.len = p.length;
          if (p.offset !== undefined) clip.offset = p.offset;
          if (p.mute !== undefined) clip.mute = p.mute;
        }
        // A batch can move or mute the tempo automation itself.
        const destination = new TempoMap(store, 'song');
        for (const { p, clip, range } of targets) {
          if (range) applyTiming(clip, retimeAudio(clip, destination, { stretch: p.stretch, range }));
          if (clip.type === 'audio') applyAudioFields(clip, p);
        }
        store.emit('playlist');
      });
      return { updated: targets.map(({ clip }) => clipInfo(clip)) };
    },
  },
  {
    name: 'edit_takes',
    title: 'Choose or combine audio takes',
    description: 'Group overlapping audio clips into passes (first id plays), choose a pass for the whole stack or for a range of absolute steps, or unstack without changing current mutes. For choose or unstack pass one clip id from a stack. get_playlist returns take.group and take.pass. A range must be covered by the chosen pass. Use apply_edits for previews.',
    inputSchema: obj({
      action: choice(['stack', 'choose', 'unstack'], 'Take operation'),
      ids: arr(int('Audio clip id'), 'Stack in this order, or one clip id for choose and unstack', { minItems: 1, maxItems: 4096 }),
      range: obj({ start: step('First included step'), end: step('Exclusive end step') }, ['start', 'end'], 'Select a phrase instead of the entire pass'),
      expectedRevision: PAGE.expectedRevision,
    }, ['action', 'ids']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Choose or combine audio takes' },
    run(a, app) {
      guardRecording(app);
      const { store } = app;
      if (a.expectedRevision && projectRevision(store) !== a.expectedRevision) fail('Project revision mismatch. Read the Playlist again.');
      const byId = new Map(store.project.playlist.clips.map((c) => [c.id, c]));
      const clips = a.ids.map((id) => byId.get(id) ?? fail('No playlist clip with id ' + id));
      const { changed, added } = editTakes(store, a.action, clips, a.range);
      const info = (c) => ({ id: c.id, track: c.track, mute: c.mute, start: c.start, length: c.len,
        ...(c.takeGroup && { group: c.takeGroup, pass: c.takePass }) });
      return { changed: changed.length, created: added.length, updated: changed.slice(0, 256).map(info),
        added: added.slice(0, 256).map(info), truncated: changed.length > 256 || added.length > 256 };
    },
  },
  {
    name: 'edit_clips',
    title: 'Edit clips',
    description: 'Act on clips chosen by `ids`, `track` (every clip on that track) or `selection` from get_selection. action: "remove", "normalize" (trimmed recordings separately or together), "crossfade" (exact overlap of two audio clips, earlier into later), "group" (move selected clips together), "ungroup", "duplicate" (copies placed after originals, or `steps` later), "slice" (cut across clips at step `at`), "slip" (advance the source offset by signed `steps` without moving the clip), "trim_left" / "trim_right" (move that edge by signed `steps`, keeping source alignment), "move" (shift the selection by signed `steps` and/or `tracks`), "make_unique" (pattern and automation clips get independent copies of their sources), "fit_to_pattern" (resize pattern clips to the pattern length), "split_by_channel" (a pattern clip becomes one clip per channel, each with its own pattern, on the free tracks below), "render_to_audio" (render the clips — through the mixer — into one new audio clip and mute them, like freezing), "mute" / "unmute".',
    inputSchema: obj({
      ids: arr(int('Clip id'), 'Clip ids', { minItems: 1 }),
      track: TRACK,
      selection: str('Act on the entire Playlist selection using selectionRevision from get_selection. For apply_edits use ids instead.', { minLength: 1, maxLength: 128 }),
      expectedRevision: PAGE.expectedRevision,
      action: choice(['remove', 'normalize', 'crossfade', 'group', 'ungroup', 'duplicate', 'slice', 'slip', 'trim_left', 'trim_right', 'move', 'make_unique', 'fit_to_pattern', 'split_by_channel', 'render_to_audio', 'mute', 'unmute'], 'What to do'),
      steps: step('Signed step offset. Duplicate takes a positive offset or defaults to the selection span.', { minimum: -MAX_STEP }),
      tracks: int('Move by this many tracks (positive is down)', { minimum: 1 - PLAYLIST_TRACKS, maximum: PLAYLIST_TRACKS - 1 }),
      at: step('Absolute position to slice at, in steps'),
      curve: choice(FADE_CURVES, 'Crossfade curve (default equalPower)'),
      tension: TENSION,
      peakDb: num('normalize: target sample peak before fades and effects, in dBFS (default −1)', { minimum: -96, maximum: 0 }),
      together: bool('normalize: preserve relative gains and match the loudest recording to peakDb'),
    }, ['action']),
    annotations: { ...WRITE, destructiveHint: true, title: 'Edit clips' },
    async run(a, app) {
      const { store } = app;
      checkRevision(store, a.expectedRevision);
      if ([a.ids, a.track, a.selection].filter((x) => x !== undefined).length !== 1) fail('Pass either ids or track or selection, one at a time.');
      if (a.action !== 'normalize' && (a.peakDb != null || a.together != null)) fail('peakDb and together are for normalize only.');
      if (a.action !== 'crossfade' && (a.curve != null || a.tension != null)) fail('curve and tension are for crossfade only.');
      if (a.action === 'slice' && a.at == null) fail('slice needs an absolute position in at');
      if (a.action !== 'slice' && a.at != null) fail('at is only used by slice');
      if (['slip', 'trim_left', 'trim_right'].includes(a.action) && a.steps == null) fail(`${a.action} needs steps`);
      if (a.action === 'move' && a.steps == null && a.tracks == null) fail('move needs steps or tracks');
      if (a.action !== 'move' && a.tracks != null) fail('tracks is only used by move');
      if (a.action === 'duplicate' && a.steps != null && a.steps <= 0) fail('duplicate needs a positive step offset');
      if (a.steps != null && !['slip', 'trim_left', 'trim_right', 'move', 'duplicate'].includes(a.action)) fail(`${a.action} does not take steps`);
      const all = store.project.playlist.clips;
      const sel = a.selection ? selectedClips(app, a.selection) : a.ids ? [...new Set(a.ids)].map((id) => clipOf(store, id)) : all.filter((c) => c.track === a.track);
      if (a.action === 'normalize') {
        const levels = await clipLevels(app, sel, a);
        edit(store, () => { for (const row of levels) row.clip.gain = row.gain; });
        store.emit('playlist');
        return { updated: levels.map(({ clip, peak, gain }) => ({ id: clip.id, gain, sourcePeak: peak, peak: peak * gain })) };
      }
      if (a.action === 'crossfade') {
        const pair = sel.length === 2 && crossfadePair(...sel, audioEnd(store, new TempoMap(store, 'song')));
        if (!pair) fail('Select two overlapping audio clips. One must start and end earlier than the other.');
        edit(store, () => crossfade(pair, a.curve, a.tension));
        store.emit('playlist');
        return { overlap: pair.overlap, updated: [clipInfo(pair.left), clipInfo(pair.right)] };
      }
      if (!sel.length) return { changed: 0 };
      if (a.action === 'group' && sel.length < 2) fail('Select at least two distinct clips to group');
      if (a.action === 'render_to_audio') {
        // renders first, then makes its own single undo step
        const ids = renderableClips(store.project, sel.map((c) => c.id)).map((c) => c.id);
        if (!ids.length) fail('Nothing to render. Select audible pattern or audio clips and check track mutes and solos.');
        const clip = await app.actions.renderClipsToAudio(ids, app.signal);
        if (!clip) fail('The render was cancelled or could not be completed.');
        return { added: [clipInfo(clip)], muted: ids };
      }
      const out = edit(store, () => {
        switch (a.action) {
          case 'remove': {
            const kill = new Set(sel);
            store.project.playlist.clips = all.filter((c) => !kill.has(c));
            pruneGroups(store);
            return { removed: sel.map((c) => c.id) };
          }
          case 'group': {
            const group = groupClips(store, sel);
            pruneGroups(store);
            return { group, changed: sel.length };
          }
          case 'ungroup': {
            const changed = ungroupClips(store, sel);
            pruneGroups(store);
            return { changed };
          }
          case 'duplicate': {
            const { start, end } = clipBounds(sel);
            const copies = copyClips(store, sel, a.steps ?? end - start);
            pruneGroups(store);
            return { added: copies.map(clipInfo) };
          }
          case 'slice': {
            const layout = automaticLayout(store);
            const added = [], updated = [];
            for (const c of sel) {
              const right = sliceClip(store, c, a.at, layout);
              if (right) { added.push(clipInfo(right)); updated.push(clipInfo(c)); }
            }
            return { added, updated };
          }
          case 'move': {
            const { start, end, top, bottom } = clipBounds(sel);
            const dx = a.steps ?? 0, dy = a.tracks ?? 0;
            if (start + dx < 0 || end + dx > MAX_STEP || top + dy < 0 || bottom + dy > store.project.playlist.tracks.length)
              fail('The move would place part of the selection outside the playlist');
            const moved = movePlan(store, sel, dx, dy);
            sel.forEach((c, i) => Object.assign(c, moved[i]));
            return { updated: sel.map(clipInfo) };
          }
          case 'slip': {
            const map = new TempoMap(store, 'song');
            const offsets = sel.map((c) => slipOffset(store, c, a.steps, map));
            sel.forEach((c, i) => { c.offset = offsets[i]; });
            return { updated: sel.map(clipInfo) };
          }
          case 'trim_left':
          case 'trim_right': {
            for (const c of sel) Object.assign(c, trimClip(store, c, a.action === 'trim_left' ? 'left' : 'right', a.steps));
            return { updated: sel.map(clipInfo) };
          }
          case 'make_unique': {
            const unique = uniqueSources(store, sel);
            if (!unique.length) fail('Choose pattern or automation clips to make unique.');
            if (unique.some((item) => item.pattern != null)) {
              store.emit('patterns');
              store.emit('selection');
            }
            return { unique };
          }
          case 'split_by_channel': {
            const made = [];
            for (const c of sel) if (c.type === 'pattern') made.push(...splitByChannel(store, c));
            if (!made.length) fail('Those clips have no pattern with two or more channels to split');
            store.emit('patterns');
            pruneGroups(store);
            return { added: made.map(clipInfo) };
          }
          case 'fit_to_pattern': {
            const patterns = sel.filter((c) => c.type === 'pattern');
            for (const c of patterns) { c.len = store.patternSteps(store.pattern(c.pat)); c.offset = 0; }
            return { changed: patterns.length };
          }
          default:
            for (const c of sel) c.mute = a.action === 'mute';
            return { changed: sel.length };
        }
      });
      store.emit('playlist');
      return out;
    },
  },
  {
    name: 'update_playlist_track',
    title: 'Update playlist track',
    description: 'Name, colour, mute or solo a playlist track, or set the default mixer output for audio clips. Clips with their own mixer value keep that output. Solo isolates sound sources and keeps automation and tempo active. Mute takes precedence.',
    inputSchema: obj({ track: TRACK, name: str('Track name'), color: COLOR, mute: bool('Mute the whole track'), solo: bool('Solo this track along with other soloed tracks'), mixer: int('Mixer track for audio clips on this track', { minimum: 0, maximum: MIXER_TRACKS - 1 }) }, ['track']),
    annotations: { ...WRITE, idempotentHint: true, title: 'Update playlist track' },
    run(a, app) {
      const { store } = app;
      const t = playlistTrackOf(store, a.track);
      edit(store, () => {
        if (a.name !== undefined) t.name = a.name.trim() || t.name;
        if (a.color) t.color = a.color;
        if (a.mute !== undefined) t.mute = a.mute;
        if (a.solo !== undefined) t.solo = a.solo;
        if (a.mixer !== undefined) t.mixer = a.mixer;
        store.emit('playlist');
      });
      return { track: a.track, name: t.name, color: t.color, mute: t.mute, solo: !!t.solo, mixer: t.mixer };
    },
  },
];

