import { fail } from './helpers.js';
import { projectRevision } from './revision.js';
import { int, step, str } from './schema.js';

export const PAGE = {
  from: step('First step in the range (inclusive)'),
  to: step('Last step in the range (exclusive)'),
  offset: int('Skip this many matching items, starting at zero', { minimum: 0 }),
  limit: int('Maximum items in this response. Follow page.nextOffset for more.', { minimum: 1, maximum: 10000 }),
  expectedRevision: str('Require the project revision from a previous page or get_project', { minLength: 1, maxLength: 128 }),
};

/** One page across multiple ordered groups, e.g. notes across rack channels.
 * Only sort groups that intersect the page. Count matches even after it fills. */
export function readPage(store, args) {
  const { from = 0, to = Infinity, offset = 0, limit = Infinity } = args;
  if (to <= from) fail('The end of the range (to) must be greater than from.');
  const revision = projectRevision(store);
  if (args.expectedRevision != null && args.expectedRevision !== revision) fail('Project revision mismatch. Read the project again before continuing.');
  let total = 0;
  let returned = 0;
  return {
    from, to, revision,
    take(items, compare) {
      const skip = Math.max(0, offset - total);
      total += items.length;
      if (skip >= items.length || returned >= limit) return [];
      const result = items.sort(compare).slice(skip, skip + limit - returned);
      returned += result.length;
      return result;
    },
    // Curves are already in time order. Keep a stable point index even
    // when a page starts in the middle of several stacked values.
    sortedRange(start, end) {
      total = end - start;
      const first = start + Math.min(offset, total);
      returned = Math.min(limit, end - first);
      return { first, end: first + returned };
    },
    meta() {
      const next = offset + returned;
      return { revision, page: { offset, returned, total, nextOffset: next < total ? next : null } };
    },
  };
}
