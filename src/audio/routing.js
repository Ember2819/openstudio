// Compute paths before touching the audio graph. A soloed bus needs its inputs, while
// a soloed instrument still needs its returns. Only the latter may feed the master.
function reach(graph, start) {
  const visited = new Set(start);
  for (const i of visited) for (const j of graph.get(i) ?? []) visited.add(j);
  return visited;
}

function edge(graph, from, to) {
  if (!graph.has(from)) graph.set(from, new Set());
  graph.get(from).add(to);
}

// Include currently audible keys so an added send cannot silently
// disconnect a compressor or vocoder. Reverse the edges for a source
// picker: a single traversal then rules out every unsafe destination.
function connected(mixer, keys, start, reverse) {
  const graph = new Map();
  const add = (from, to) => reverse ? edge(graph, to, from) : edge(graph, from, to);
  mixer.forEach((m, i) => {
    for (const dest of Object.keys(m.sends)) add(i, Number(dest));
  });
  for (const [key, source] of keys) add(source, Number(key.split(':')[0]));
  return reach(graph, [start]);
}

export function feedbackSources(mixer, to, keys = mixerRouting(mixer).keys) {
  return connected(mixer, keys, to, false);
}

export function feedbackDestinations(mixer, from, keys = mixerRouting(mixer).keys) {
  return connected(mixer, keys, from, true);
}

export function mixerRouting(mixer) {
  const sends = new Map();
  const keys = new Map();
  const selected = [];
  const candidates = [];
  mixer.forEach((m, i) => {
    if (i && m.solo) selected.push(i);
    for (const to of Object.keys(m.sends)) edge(sends, i, Number(to));
    if (m.bypass) return;
    m.fx.forEach((fx, slot) => {
      if (!fx?.on || (fx.type !== 'sidechain' && fx.type !== 'vocoder')) return;
      const source = Math.round(fx.params.source ?? 1);
      if (source > 0 && source < mixer.length) candidates.push({ source, track: i, slot });
    });
  });

  // Key inputs are also audio connections. Account for other keys as well as
  // sends so enabling a second sidechain cannot close a feedback loop.
  const graph = new Map();
  for (const [i, tos] of sends) graph.set(i, new Set(tos));
  for (const { source, track, slot } of candidates) {
    if (reach(graph, [track]).has(source)) continue;
    edge(graph, source, track);
    keys.set(track + ':' + slot, source);
  }
  if (!selected.length) return { keys, solo: null };
  const reverse = new Map();
  for (const [from, tos] of graph) for (const to of tos) edge(reverse, to, from);
  const outputs = reach(sends, selected);
  const inputs = reach(reverse, selected);
  // A key on a return (or the master) should still shape the soloed signal,
  // without sending the key source's own dry signal to the master.
  for (const { track, slot, source } of candidates) {
    if (!keys.has(track + ':' + slot)) continue;
    if (track === 0 || outputs.has(track)) for (const i of reach(reverse, [source])) inputs.add(i);
  }
  return { keys, solo: { inputs, outputs } };
}
