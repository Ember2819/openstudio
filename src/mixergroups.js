// Mixer track groups: tracks that share a group number (1-8) move together — a fader moves the others by the same
// amount, mute and solo switch them all. Hold Alt to move one track on its own. The master is never grouped.
export const GROUPS = 8;
export const GROUP_COLORS = ['#e8a33d', '#4fb3e8', '#8bd448', '#e85f8a', '#a77be8', '#46d1b5', '#e8d23d', '#e87a4f'];

export const validGroup = (g) => Number.isInteger(g) && g >= 1 && g <= GROUPS;

/** The other tracks in track i's group. */
export function groupMates(mixer, i) {
  const g = mixer[i]?.group;
  if (!validGroup(g) || i === 0) return [];
  const out = [];
  mixer.forEach((m, j) => { if (j > 0 && j !== i && m.group === g) out.push(j); });
  return out;
}

// Temporary selection and saved groups can overlap. Visit each strip once,
// even when more than one member of a linked group is selected.
export function mixerTargets(mixer, i, { alone = false, selection, groups = true } = {}) {
  if (alone || !i) return [i];
  const targets = new Set([i]);
  if (selection?.has(i)) for (const j of selection) if (j && mixer[j]) targets.add(j);
  if (groups) {
    const linked = new Set();
    for (const j of targets) if (validGroup(mixer[j].group)) linked.add(mixer[j].group);
    if (linked.size) mixer.forEach((m, j) => { if (j && linked.has(m.group)) targets.add(j); });
  }
  return [...targets];
}

/**
 * Set track i's fader to `vol`; its group mates move by the same amount (in fader travel), each stopping at its end
 * stop. Returns the tracks that changed (i first).
 */
export function setGroupVolume(mixer, i, vol, options) {
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const delta = clamp(vol) - mixer[i].vol;
  mixer[i].vol = clamp(vol);
  const changed = [i];
  if (!delta) return changed;
  for (const j of mixerTargets(mixer, i, options).slice(1)) { mixer[j].vol = clamp(mixer[j].vol + delta); changed.push(j); }
  return changed;
}

/** Set mute or solo ('mute' | 'solo') on track i and its group. Returns the tracks that changed. */
export function setGroupFlag(mixer, i, flag, on, options) {
  const tracks = mixerTargets(mixer, i, options);
  for (const j of tracks) mixer[j][flag] = on;
  return tracks;
}
