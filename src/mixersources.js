import { clipMixer } from './timeline.js';

// One pass over project references, including the sources outside the
// Channel Rack. Keep disabled routes here too: they can be unmuted later.
export function mixerSources(project) {
  const inputs = project.mixer.map(() => ({
    channels: [], pads: [], lanes: [], receives: [], keys: [], controls: new Set(), sends: new Set(), slots: new Set(),
  }));
  for (const ch of project.channels) {
    inputs[ch.mixer].channels.push(ch);
    ch.pads?.forEach((pad, index) => {
      if (pad.mixer != null) inputs[pad.mixer].pads.push({ channel: ch, index });
    });
  }
  // Keep a reserved lane output and include every additional destination
  // used by its clips, without listing a lane twice on any strip.
  const lanes = new Map();
  for (const c of project.playlist.clips) {
    if (c.type !== 'audio') continue;
    if (!lanes.has(c.track)) lanes.set(c.track, new Set());
    lanes.get(c.track).add(clipMixer(project, c));
  }
  project.playlist.tracks.forEach(({ mixer }, index) => {
    const outputs = lanes.get(index);
    if (mixer && !outputs?.has(mixer)) inputs[mixer].lanes.push(index);
    if (outputs) for (const dest of outputs) inputs[dest].lanes.push(index);
  });
  project.mixer.forEach((m, from) => {
    for (const dest of Object.keys(m.sends)) inputs[dest].receives.push(from);
    m.fx.forEach((fx, slot) => {
      if (fx?.type !== 'sidechain' && fx?.type !== 'vocoder') return;
      const source = Math.round(fx.params.source);
      if (source > 0 && inputs[source]) inputs[from].keys.push({ source, slot, type: fx.type });
    });
  });
  for (const { target } of [...project.automations, ...project.controllerLinks]) {
    // An old project can retain an orphaned automation curve for editing.
    if (!Number.isInteger(target.track) || !inputs[target.track]) continue;
    if (target.kind === 'mixer') inputs[target.track].controls.add(target.param);
    if (target.kind === 'send') inputs[target.track].sends.add(target.to);
    if (target.kind === 'fx' || target.kind === 'slotMix') inputs[target.track].slots.add(target.slot);
  }
  return inputs;
}

/** Can the channel's insert be adjusted without changing any other signal? */
export function dedicatedInsert(project, inputs, ch) {
  if (!ch.mixer) return false;
  const m = project.mixer[ch.mixer], src = inputs[ch.mixer];
  return !m.bus && !m.group && !src.receives.length && !src.lanes.length && src.channels.length === 1 &&
    !src.pads.some((p) => p.channel !== ch);
}
