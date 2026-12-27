// Clients can ask for a preview and later apply it only to the project they saw.
// Store.rev is an event counter: it advances for meter/UI updates and misses
// unannounced edits in a drag. Compare the actual state on demand instead.
import { watchProject } from '../projectio.js';

const revisions = new WeakMap();
const epoch = Date.now().toString(36);
let next = 0;

export function projectRevision(store) {
  const prev = revisions.get(store);
  if (prev?.unchanged()) return prev.key;
  const key = epoch + '-' + (++next).toString(36);
  revisions.set(store, { key, unchanged: watchProject(store, { selection: true }) });
  return key;
}
