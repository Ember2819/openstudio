// A recorded pass can span several clips after a slice. All of the
// pieces retain the same pass number. Ordinary move groups are independent.
const fresh = (store) => 't' + store.uid();

export function clearTake(c) {
  delete c.takeGroup;
  delete c.takePass;
}

export function validTake(c) {
  return c.type === 'audio' && typeof c.takeGroup === 'string' && /^t[0-9]{1,15}$/.test(c.takeGroup) &&
    Number.isSafeInteger(c.takePass) && c.takePass > 0;
}

export function linkPasses(store, clips) {
  if (clips.length < 2) return;
  const id = fresh(store);
  clips.forEach((c, i) => { c.takeGroup = id; c.takePass = i + 1; });
}

/** Loop crossings link passes. A pickup or a seek starts a different group. */
export function linkRecordings(store, takes, clips) {
  const grouped = new Map();
  takes.forEach(({ group }, i) => {
    if (group == null) return;
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(clips[i]);
  });
  for (const list of grouped.values()) linkPasses(store, list);
}

export function pruneTakes(clips) {
  const first = new Map(), multiple = new Set();
  for (const c of clips) if (c.takeGroup != null) {
    if (!first.has(c.takeGroup)) first.set(c.takeGroup, c.takePass);
    else if (first.get(c.takeGroup) !== c.takePass) multiple.add(c.takeGroup);
  }
  if (first.size > multiple.size) {
    for (const c of clips) if (c.takeGroup != null && !multiple.has(c.takeGroup)) clearTake(c);
  }
}

export function remapTakes(store, copies) {
  pruneTakes(copies);
  const groups = new Map();
  for (const c of copies) if (c.takeGroup != null) {
    if (!groups.has(c.takeGroup)) groups.set(c.takeGroup, fresh(store));
    c.takeGroup = groups.get(c.takeGroup);
  }
}

export function takeStack(store, clip) {
  if (!clip?.takeGroup) return [];
  const passes = new Map();
  for (const c of store.project.playlist.clips) {
    if (c.takeGroup !== clip.takeGroup) continue;
    if (!passes.has(c.takePass)) passes.set(c.takePass, { number: c.takePass, clips: [], live: 0 });
    const pass = passes.get(c.takePass);
    pass.clips.push(c);
    if (!c.mute) pass.live++;
  }
  return [...passes.values()].sort((a, b) => a.number - b.number);
}
