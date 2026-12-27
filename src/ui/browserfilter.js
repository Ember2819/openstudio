import { soundQuery } from '../soundquery.js';

// A matching folder keeps its subtree unless descendants can be excluded.
export function filterBrowser(list, query) {
  const filter = typeof query === 'string' ? soundQuery(query) : query;
  if (filter.empty) return list;
  const visit = (nodes, parent) => {
    const matches = [];
    for (const node of nodes) {
      const path = parent + (node.keywords ? node.keywords + ' ' : '') + node.label;
      const hit = filter.match(path);
      if (hit && !(node.children && filter.negative)) matches.push(node);
      else if (node.children) {
        const children = visit(node.children, path + ' / ');
        if (children.length || (hit && !node.children.length)) matches.push({ ...node, children });
      }
    }
    return matches;
  };
  return visit(list, '');
}
