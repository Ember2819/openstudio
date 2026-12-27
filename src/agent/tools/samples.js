import { bool, choice, int, num, obj, ref, str } from '../schema.js';
import { channelOf, fail } from '../helpers.js';
import { projectRevision } from '../revision.js';
import { CHANNEL_MODES } from '../../audio/sampleedit.js';
import { openSampleCopy, SAMPLE_DESTINATIONS } from '../../samplecopy.js';
import { padIndex, padSlot } from './pads.js';

function destination(store, args) {
  const kind = args.destination ?? 'library';
  const target = { kind };
  if (kind === 'sampler' || kind === 'layer') {
    if (args.channel == null) fail('Specify the destination channel.');
    target.channel = channelOf(store, args.channel).id;
  } else if (args.channel != null) fail('Only sampler and layer take a channel.');
  if (kind === 'layer') {
    if (args.pad == null || args.layer == null) fail('Specify the destination pad and layer number.');
    target.index = padIndex(args.pad);
    target.layer = args.layer - 1;
  } else if (args.pad != null || args.layer != null) fail('Only a layer destination takes pad and layer numbers.');
  if (kind === 'clip') {
    if (args.clip == null) fail('Specify the audio clip id.');
    target.clip = args.clip;
  } else if (args.clip != null) fail('Only a clip destination takes a clip id.');
  return target;
}

export const tools = [{
  name: 'edit_sample',
  title: 'Edit a copy of a sample',
  description: 'Make a 32-bit float WAV copy of a project sample. Select decoded source frames [start, end), then optionally trim silence, process channels, reverse, remove DC, fade, normalize, adjust gain and invert. The original stays in the project. Default destination is the sample library. With a sampler, layer or clip destination, only that reference changes. Use dryRun to measure audio, then expectedRevision to apply as one undoable edit.',
  inputSchema: obj({
    sample: int('Sample id in get_project or import_sample'),
    name: str('Copy name without a path', { minLength: 1, maxLength: 160, pattern: '^[^/\\\\]+$' }),
    destination: choice(SAMPLE_DESTINATIONS, 'library, newSampler, existing single-sample sampler, drum layer or audio clip'),
    channel: ref('Destination sampler or drum kit'),
    pad: padSlot,
    layer: int('One-based layer number', { minimum: 1, maximum: 32 }),
    clip: int('Destination audio clip id'),
    start: int('First decoded frame (inclusive), default 0', { minimum: 0 }),
    end: int('First excluded frame, default source length', { minimum: 1 }),
    trimDb: num('Trim quiet edges below this amplitude in dBFS', { minimum: -120, maximum: 0 }),
    fadeIn: int('Fade in over this many output frames', { minimum: 0 }),
    fadeOut: int('Fade out over this many output frames', { minimum: 0 }),
    channels: choice(CHANNEL_MODES, 'Stereo channel processing. Mono averages L and R. Side is (L - R) / 2'),
    reverse: bool('Reverse the selected audio'),
    invert: bool('Invert polarity'),
    removeDc: bool('Subtract each selected channel’s average'),
    normalizeDb: num('Normalize peak level in dBFS, linking channels', { minimum: -96, maximum: 0 }),
    gainDb: num('Gain after normalization, in dB', { minimum: -96, maximum: 24 }),
    dryRun: bool('Measure the result without adding a sample'),
    expectedRevision: str('Require this project revision', { minLength: 1, maxLength: 128 }),
  }, ['sample']),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  async run(args, app) {
    const { store } = app;
    const revision = projectRevision(store);
    if (args.expectedRevision && args.expectedRevision !== revision) fail('Project revision mismatch. Preview the edit again.');
    const target = destination(store, args);
    const copy = await openSampleCopy(app, args.sample, target);
    const result = await copy.render(args);
    const { buffer } = copy;
    const source = { sample: args.sample, sampleRate: buffer.sampleRate, frames: buffer.length, channels: buffer.numberOfChannels };
    const info = { source, ...result.info, clipping: result.info.peak > 1, destination: target.kind };
    if (args.dryRun) {
      copy.verify();
      if (revision !== projectRevision(store)) fail('The project changed during preview. Preview the edit again.');
      return { ...info, revision, dryRun: true };
    }
    const saved = await copy.publish(result, target, args.name);
    return { ...info, ...saved, revision: projectRevision(store) };
  },
}];
