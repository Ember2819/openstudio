import { mixerSources } from './mixersources.js';

const normalize = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();

export const trackLabel = (i, name) => i && name !== 'Insert ' + i ? i + ' · ' + name : name;

// One index per picker, including sources whose names only appear as
// automatic strip labels. Empty inserts remain directly addressable.
export function trackIndex(store, { include = () => true, monitor, follow } = {}) {
  const p = store.project, used = store.usedMixerTracks(), inputs = mixerSources(p);
  if (monitor != null) used.add(monitor);
  const rows = [];
  if (follow) {
    const { name, short, detail } = typeof follow === 'string' ? { name: 'Follow kit', short: 'KIT', detail: follow } : follow;
    rows.push({ i: null, name, short, detail, terms: normalize(name + ' ' + detail), used: true });
  }
  p.mixer.forEach((m, i) => {
    if (!include(i)) return;
    const src = inputs[i];
    const sources = [...new Set([
      ...src.channels.map((ch) => ch.name), ...src.pads.map(({ channel }) => channel.name),
      ...src.lanes.map((k) => p.playlist.tracks[k].name), ...src.receives.map((k) => p.mixer[k].name),
    ])];
    const effects = m.fx.filter(Boolean);
    const auto = m.name === 'Insert ' + i;
    const name = auto && sources.length === 1 ? sources[0] : m.name;
    const detail = [
      i === monitor && 'Live input',
      sources.length > 1 ? sources.length + ' inputs' : sources.length && sources[0] !== name && sources[0],
      effects.length && effects.length + ' FX', m.mute && 'Muted', m.solo && 'Solo',
    ].filter(Boolean).join(' · ');
    const color = m.color || src.channels[0]?.color || p.playlist.tracks[src.lanes[0]]?.color || src.pads[0]?.channel.color;
    const terms = normalize([i ? 'insert ' + i : 'master 0', m.name, ...sources, ...effects.map((fx) => fx.type), detail].join(' '));
    rows.push({ i, name, detail, color, terms, used: used.has(i) });
  });
  return rows.sort((a, b) => Number(b.used) - Number(a.used));
}

export function matchTracks(rows, query) {
  const q = normalize(query);
  if (!q) return rows;
  const number = /^(?:(?:insert|track|fx)\s*)?#?(\d+)$/.exec(q);
  if (number) {
    const n = String(Number(number[1]));
    const tracks = rows.filter((row) => row.i != null && String(row.i).startsWith(n))
      .sort((a, b) => a.i - b.i);
    // A plain number can also be a familiar instrument or channel name.
    if (q !== number[1]) return tracks;
    return tracks.concat(rows.filter((row) => !String(row.i).startsWith(n) && row.terms.split(/\s+/).includes(q)));
  }
  const parts = q.split(/\s+/);
  return rows.filter((row) => parts.every((word) => row.terms.includes(word)));
}
