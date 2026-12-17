// Match across the folder path, so "808 kick" finds a Kick in an 808 kit.
// An unfiltered subtree is shared with the cached catalog, never mutated.
export function filterBrowser(list, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return list;
  const visit = (nodes, words) => {
    const matches = [];
    for (const node of nodes) {
      const name = node.label.toLowerCase();
      const remaining = words.filter((w) => !name.includes(w));
      if (!remaining.length) matches.push(node);
      else if (node.children) {
        const children = visit(node.children, remaining);
        if (children.length) matches.push({ ...node, children });
      }
    }
    return matches;
  };
  return visit(list, terms);
}
