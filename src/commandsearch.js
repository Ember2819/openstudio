// Search labels, their shortcut, and terms a musician might use to find them.
// Keep project names as plain text. A search never builds a regular expression
// from a file name or from the query.
const words = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();

export function commandIndex(entries) {
  return entries.map((item) => {
    const name = words(item.label);
    return { item, name, all: [name, words(item.group), words(item.key || ''), words(item.terms || '')].join(' ') };
  });
}

export function searchCommands(index, query, max = 60) {
  const text = words(query);
  if (!text) return index.slice(0, max).map((row) => row.item);
  const tokens = text.split(' ');
  const matches = [];
  for (const row of index) {
    const { name, all } = row;
    if (!tokens.every((word) => all.includes(word))) continue;
    const score = name === text ? 0
      : name.startsWith(text) ? 1
        : name.includes(' ' + text) ? 2
          : name.includes(text) ? 3
            : tokens.every((word) => name.includes(word)) ? 4
              : all.includes(text) ? 5 : 6;
    matches.push({ item: row.item, score });
  }
  matches.sort((a, b) => a.score - b.score);
  return matches.slice(0, max).map((row) => row.item);
}
