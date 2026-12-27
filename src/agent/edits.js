// Run existing edit tools against a disposable Store. The live transport,
// history, engine and file API are never attached to the preview.
import { Transport } from '../audio/transport.js';
import { checkTimeline } from '../timeline.js';
import { fail, guardRecording } from './helpers.js';
import { arr, bool, choice, obj, str } from './schema.js';
import { projectRevision } from './revision.js';

const editable = [
  'set_project', 'add_channel', 'update_channel', 'set_pads', 'set_zones', 'slice_sample', 'manage_channel',
  'add_pattern', 'update_pattern', 'pattern_action', 'set_notes', 'add_notes',
  'set_steps', 'edit_steps', 'remove_notes', 'transform_notes', 'markers', 'add_clips',
  'update_clips', 'edit_clips', 'edit_takes', 'edit_time', 'update_playlist_track', 'create_automation',
  'update_automation', 'edit_automation', 'remove_automation', 'update_mixer_track', 'set_effect',
  'move_effect', 'move_mixer_track', 'route_channels', 'route_mixer_tracks', 'set_send', 'reset_mixer', 'setup_song', 'compose', 'build_song', 'arrange',
];

const editSchema = obj({
  tool: choice(editable, 'Project edit tool to run'),
  arguments: { type: 'object', description: 'Normal tool arguments. Use {"$ref":"alias.id"} to read an earlier result.' },
  as: str('Optional unique name for this result', { pattern: '^[A-Za-z][A-Za-z0-9_]*$', maxLength: 64 }),
}, ['tool']);

function resolveRefs(value, results, depth = 0) {
  if (depth > 32) fail('Edit arguments are nested too deeply.');
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, results, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '$ref')) {
    const ref = value.$ref;
    if (typeof ref !== 'string' || Object.keys(value).length !== 1) fail('A result reference must be an object with a single $ref string.');
    const [alias, ...path] = ref.split('.');
    if (!results.has(alias)) fail('No earlier result named "' + alias + '". Assign it with "as" first.');
    let found = results.get(alias);
    for (const key of path) {
      if (!key || !found || typeof found !== 'object' || !Object.hasOwn(found, key)) fail('Unknown result path "' + ref + '"');
      found = found[key];
    }
    // Only scalar substitutions: callers cannot expand earlier results into an
    // unbounded tree or mutate another step's returned objects by reference.
    if (found !== null && typeof found === 'object') fail('Reference "' + ref + '" must point to an id, string, number or boolean.');
    return found;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, results, depth + 1)]));
}

function checkAction(tool, args) {
  if (['set_pads', 'set_effect', 'remove_notes', 'transform_notes', 'edit_clips', 'update_clips', 'edit_automation', 'edit_takes', 'move_mixer_track', 'route_channels', 'route_mixer_tracks'].includes(tool) && args?.expectedRevision != null) fail('Use expectedRevision on the entire apply_edits batch.');
  if ((tool === 'add_channel' && args?.path !== undefined) ||
    (tool === 'set_zones' && Array.isArray(args?.zones) && args.zones.some((z) => z?.path !== undefined))) fail('Import the sample first, then use its sample id.');
  if (tool === 'edit_clips' && args?.action === 'render_to_audio') fail('Render clips in a separate call.');
  if (tool === 'set_project' && (args?.metronome != null || args?.loopEnabled != null)) fail('Change playback controls in a separate call.');
  if (tool === 'markers' && ['jump', 'loop'].includes(args?.action)) fail('Control the playhead in a separate call.');
}

function draftFor(app) {
  const store = app.store.renderCopy();
  store.editing = true; // no inner checkpoints, only the final commit makes a history entry
  const engine = {
    syncFx() {}, resetFx() {}, syncAll() {},
    ensureSample(id) {
      app.signal?.throwIfAborted();
      const sample = store.samples.get(id);
      if (!sample || sample !== app.store.samples.get(id)) fail('The project changed while resolving a sample.');
      return sample.buffer ?? app.engine.ensureSample(id);
    },
  };
  const actions = { catalog: () => app.actions.catalog(), resetMixer: () => store.resetMixer() };
  return {
    staging: true, store, engine, actions, transport: new Transport(store, engine), signal: app.signal,
    presets: app.presets && { entries: app.presets.entries },
    effectPresets: app.effectPresets && { entries: app.effectPresets.entries },
  };
}

export function createEditTool(run) {
  return {
    name: 'apply_edits',
    title: 'Preview or apply project edits',
    description: 'Run up to 64 project edits in order, as a single undo step. dryRun previews their results without changing the project. Optionally pass expectedRevision from get_project to guard against stale edits. A result named with "as" can supply later arguments via {"$ref":"keys.id"} or {"$ref":"clips.added.0.id"}. Use separate calls for file access, playback, rendering and recording. On failure no step is committed.',
    inputSchema: obj({
      edits: arr(editSchema, 'Ordered project edits', { minItems: 1, maxItems: 64 }),
      dryRun: bool('Preview without committing (default false)'),
      expectedRevision: str('Revision from get_project or an earlier preview', { minLength: 1, maxLength: 128 }),
    }, ['edits']),
    annotations: { title: 'Apply project edits', readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async run(a, app) {
      const { store, transport, signal } = app;
      if (!a.dryRun) guardRecording(app);
      const before = projectRevision(store);
      if (a.expectedRevision != null && a.expectedRevision !== before) fail('Project revision mismatch. Call get_project and review the changes before retrying.');
      const draft = draftFor(app);
      const aliases = new Map();
      const results = [];
      let setup = false;
      let resetLoop = false;
      for (const [i, edit] of a.edits.entries()) {
        signal?.throwIfAborted();
        const { tool, as } = edit;
        try {
          if (as && aliases.has(as)) fail('Duplicate result name "' + as + '"');
          const args = resolveRefs(edit.arguments ?? {}, aliases);
          checkAction(tool, args);
          const result = await run(draft, tool, args);
          if (!result.ok) fail(result.error);
          checkTimeline(draft.store);
          if (tool === 'setup_song') {
            setup = true;
            resetLoop ||= !!args.clear;
          }
          if (as) aliases.set(as, result.value);
          results.push({ tool, as, value: result.value });
        } catch (err) {
          fail('Edit ' + (i + 1) + ' (' + tool + '): ' + err.message + ' No edits were applied.');
        }
      }
      signal?.throwIfAborted();
      if (projectRevision(store) !== before) fail('The project changed while preparing the edits. No edits were applied. Call get_project before retrying.');
      if (draft.presets?.entries !== app.presets?.entries || draft.effectPresets?.entries !== app.effectPresets?.entries) {
        fail('The preset library changed while preparing edits. Check the latest sounds and retry.');
      }
      const changed = draft.store.snapshot() !== store.snapshot();
      if (!a.dryRun && changed) {
        guardRecording(app);
        const mode = transport.mode;
        store.transaction(() => { store.project = draft.store.project; });
        if (setup) {
          transport.stop();
          transport.seek(0);
          if (resetLoop) transport.setLoop(false);
        }
        store.emit('project', { history: true });
        if (mode !== transport.mode && transport.playing) transport.seek(transport.position(), { setStart: false });
        transport.emit('bpm');
        transport.emit('mode');
        transport.emit('change');
      }
      return { applied: !a.dryRun && changed, changed, revision: projectRevision(store), results };
    },
  };
}
