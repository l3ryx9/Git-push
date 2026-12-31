/**
 * Recherche et remplacement de texte (littéral, jamais interprété comme une regex).
 * Module pur, testé par `npm test`.
 */
export type TextMatch = { line: number; start: number; end: number };

function matcher(query: string, caseSensitive: boolean): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");
}

/** Occurrences ligne par ligne (ligne à partir de 0), limitées à `limit`. */
export function findMatches(text: string, query: string, caseSensitive = false, limit = 5000): TextMatch[] {
  const out: TextMatch[] = [];
  if (!query || query.includes("\n")) return out;
  const re = matcher(query, caseSensitive);
  const lines = text.split("\n");
  for (let line = 0; line < lines.length && out.length < limit; line++) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while (out.length < limit && (m = re.exec(lines[line]))) out.push({ line, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Remplace une seule occurrence trouvée par `findMatches`. */
export function replaceMatch(text: string, match: TextMatch, replacement: string): string {
  const lines = text.split("\n");
  const line = lines[match.line];
  if (line === undefined) return text;
  lines[match.line] = line.slice(0, match.start) + replacement + line.slice(match.end);
  return lines.join("\n");
}

export function replaceEvery(text: string, query: string, replacement: string, caseSensitive = false): { text: string; count: number } {
  if (!query || query.includes("\n")) return { text, count: 0 };
  let count = 0;
  const next = text.replace(matcher(query, caseSensitive), () => {
    count++;
    return replacement;
  });
  return { text: next, count };
}

/** Extrait d'une ligne centré sur l'occurrence (résultats de la recherche globale). */
export function excerpt(line: string, start: number, width = 110): string {
  const from = Math.max(0, start - Math.floor(width / 3));
  const part = line.slice(from, from + width).replace(/\r$/, "").trim();
  return `${from > 0 ? "…" : ""}${part}${from + width < line.length ? "…" : ""}`;
}
