/** Choix ligne par ligne : calcul pur (aucun accès au dépôt). */
import { diffOps, splitLines, type Op } from "./diff";

export interface LineRow {
  /** Indice de l'opération, à renvoyer pour la choisir (-1 : ligne de contexte). */
  op: number;
  t: 0 | 1 | -1;
  text: string;
}
export interface LineBlock {
  header: string;
  rows: LineRow[];
}

const opsOf = (a: string[], b: string[]): Op[] => diffOps(a, b);

/**
 * Applique à `a` uniquement les changements choisis parmi ceux qui mènent à `b`.
 * Aucun choix : `a` à l'octet près. Tous les choix : `b` à l'octet près.
 */
export function applySelection(a: string, b: string, selected: Set<number>): string {
  const from = splitLines(a);
  const to = splitLines(b);
  const eol = /\r\n/.test(a || b) ? "\r\n" : "\n";
  const out: string[] = [];
  const push = (line: string) => {
    // Une dernière ligne sans saut de ligne ne doit jamais se coller à la suivante.
    if (out.length && !out[out.length - 1].endsWith("\n")) out[out.length - 1] += eol;
    out.push(line);
  };
  opsOf(from, to).forEach((op, i) => {
    if (op.t === 0) push(from[op.ai]);
    else if (op.t === -1) {
      if (!selected.has(i)) push(from[op.ai]);
    } else if (selected.has(i)) push(to[op.bi]);
  });
  return out.join("");
}

/** Blocs modifiés avec trois lignes de contexte. */
export function changeBlocks(a: string, b: string, context = 3): LineBlock[] {
  const from = splitLines(a);
  const to = splitLines(b);
  const ops = opsOf(from, to);
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.t === 0) return;
    for (let j = Math.max(0, i - context); j <= Math.min(ops.length - 1, i + context); j++) keep[j] = true;
  });
  const strip = (s: string) => s.replace(/\r?\n$/, "");
  const blocks: LineBlock[] = [];
  let i = 0;
  while (i < ops.length) {
    if (!keep[i]) {
      i++;
      continue;
    }
    const rows: LineRow[] = [];
    let line = 0;
    for (; i < ops.length && keep[i]; i++) {
      const o = ops[i];
      if (!line) line = (o.ai >= 0 ? o.ai : o.bi) + 1;
      rows.push({ op: o.t === 0 ? -1 : i, t: o.t, text: strip(o.t === 1 ? to[o.bi] : from[o.ai]) });
    }
    blocks.push({ header: `@@ ${line}`, rows });
  }
  return blocks;
}
