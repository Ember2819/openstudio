import { channelGain, faderToGain } from '../util.js';

function db(gain) {
  return gain > 0 ? Math.round(200 * Math.log10(gain)) / 10 : null;
}

function change(before, after, gain) {
  return { beforeDb: db(gain(before)), afterDb: db(gain(after)) };
}

/** Compare the actual saved controls, including any starting plan and
 * the final calibration. Omit internal planner metadata and unchanged
 * slots. A null level means off. Slot numbers match the MCP tools. */
export function mixChanges(current, proposed) {
  const changes = [];
  proposed.channels.forEach((next, i) => {
    const was = current.channels[i];
    if (was.mixer === next.mixer && was.vol === next.vol) return;
    const row = { channel: next.id, name: next.name, ...change(was.vol, next.vol, channelGain) };
    if (was.mixer !== next.mixer) row.route = { from: was.mixer, to: next.mixer };
    changes.push(row);
  });
  proposed.mixer.forEach((next, track) => {
    const was = current.mixer[track];
    const row = { track, name: next.name, ...change(was.vol, next.vol, faderToGain) };
    if (was.name !== next.name) row.previousName = was.name;
    if (was.pan !== next.pan) row.pan = { from: was.pan, to: next.pan };
    next.fx.forEach((fx, slot) => {
      const previous = was.fx[slot];
      if (previous == null && fx == null) return;
      if (JSON.stringify(previous) === JSON.stringify(fx)) return;
      (row.effects ??= []).push({ slot, type: fx?.type ?? previous.type, action: !fx ? 'remove' : !previous ? 'add' : 'update' });
    });
    for (const dest of new Set([...Object.keys(was.sends), ...Object.keys(next.sends)])) {
      const old = was.sends[dest], level = next.sends[dest];
      if (old === level) continue;
      (row.sends ??= []).push({ to: +dest, action: level == null ? 'remove' : old == null ? 'add' : 'update',
        ...change(old ?? 0, level ?? 0, faderToGain) });
    }
    if (was.vol !== next.vol || row.previousName != null || row.pan || row.effects || row.sends) changes.push(row);
  });
  return changes;
}
