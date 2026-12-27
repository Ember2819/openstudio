/** Case and accent insensitive. A term can match any part of the path.
 * Match wildcard fragments in order without evaluating user-entered regex. */
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function term(raw) {
  const words = fold(raw).split('*').filter(Boolean);
  if (words.length === 1) return (text) => text.includes(words[0]);
  return (text) => {
    let start = 0;
    for (const word of words) {
      const index = text.indexOf(word, start);
      if (index < 0) return false;
      start = index + word.length;
    }
    return true;
  };
}

export function soundQuery(query) {
  const groups = [[]];
  let exclude = false, negative = false;
  for (const token of query.trim().match(/-?"[^"]*"?|[^\s"]+/g) || []) {
    if (token === 'AND') continue;
    if (token === 'OR') {
      if (groups.at(-1).length) groups.push([]);
      exclude = false;
      continue;
    }
    if (token === 'NOT') { exclude = true; continue; }
    const minus = token.length > 1 && token.startsWith('-');
    const text = token.slice(minus ? 1 : 0).replace(/^"|"$/g, '').trim();
    if (!text) continue;
    const match = term(text);
    negative ||= exclude || minus;
    groups.at(-1).push(exclude || minus ? (s) => !match(s) : match);
    exclude = false;
  }
  if (!groups.at(-1).length) groups.pop();
  return {
    empty: !groups.length, negative,
    match(path) {
      if (!groups.length) return true;
      const text = fold(path);
      return groups.some((terms) => terms.every((match) => match(text)));
    },
  };
}
