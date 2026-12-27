// Clients can ask for a preview and later apply it only to the project they saw.
// Store.rev is an event counter: it advances for meter/UI updates and misses
// unannounced edits in a drag. Compare the actual state on demand instead.
const revisions = new WeakMap();
const epoch = Date.now().toString(36);
let next = 0;

export function projectRevision(store) {
  const text = store.snapshot();
  const prev = revisions.get(store);
  if (prev && prev.session === store.session && prev.text === text && prev.samples.size === store.samples.size) {
    let same = true;
    for (const [id, sample] of store.samples) if (prev.samples.get(id) !== sample) { same = false; break; }
    if (same) return prev.key;
  }
  const key = epoch + '-' + (++next).toString(36);
  revisions.set(store, { key, session: store.session, text, samples: new Map(store.samples) });
  return key;
}
