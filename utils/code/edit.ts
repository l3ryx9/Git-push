/**
 * Opérations d'édition de code (indentation, commentaire, annuler…). Fonctions pures :
 * texte + sélection en entrée, texte + sélection en sortie. Testées par `npm test`.
 */
export type Edit = { text: string; start: number; end: number };

/** Indentation du fichier : celle déjà utilisée, sinon l'usage du langage. */
export function indentUnit(text: string, path: string): string {
  if (/(^|\/)(Makefile|[^/]+\.mk)$|\.go$/i.test(path)) return "\t";
  let tabs = 0;
  let spaces = 0;
  let smallest = 8;
  for (const line of text.split("\n", 400)) {
    if (line.startsWith("\t")) tabs++;
    const width = /^( +)\S/.exec(line)?.[1].length ?? 0;
    if (width >= 2) {
      spaces++;
      smallest = Math.min(smallest, width);
    }
  }
  if (tabs > spaces) return "\t";
  if (spaces) return " ".repeat(smallest >= 4 ? 4 : 2);
  return /\.(py|kt|kts|java|rs|swift|c|h|cpp)$/i.test(path) ? "    " : "  ";
}

const lineStart = (text: string, at: number) => (at <= 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1);
const lineEnd = (text: string, at: number) => {
  const i = text.indexOf("\n", at);
  return i < 0 ? text.length : i;
};

/** Début et fin des lignes touchées par la sélection. */
function block(e: Edit): [number, number] {
  const last = e.end > e.start && e.text[e.end - 1] === "\n" ? e.end - 1 : e.end;
  return [lineStart(e.text, e.start), lineEnd(e.text, last)];
}

function mapLines(e: Edit, change: (lines: string[]) => string[]): Edit {
  const [from, to] = block(e);
  const before = e.text.slice(from, to).split("\n");
  const after = change(before).join("\n");
  const text = e.text.slice(0, from) + after + e.text.slice(to);
  if (e.start !== e.end) return { text, start: from, end: from + after.length };
  const at = Math.max(from, e.start + (after.length - (to - from)));
  return { text, start: at, end: at };
}

export const indent = (e: Edit, unit: string): Edit => mapLines(e, (lines) => lines.map((l) => (l || lines.length === 1 ? unit + l : l)));

export const outdent = (e: Edit, unit: string): Edit =>
  mapLines(e, (lines) =>
    lines.map((l) => (l.startsWith(unit) ? l.slice(unit.length) : l.replace(unit === "\t" ? /^(\t| {1,4})/ : new RegExp(`^(\\t| {1,${unit.length}})`), "")))
  );

export function insert(e: Edit, value: string): Edit {
  const at = e.start + value.length;
  return { text: e.text.slice(0, e.start) + value + e.text.slice(e.end), start: at, end: at };
}

/** Ajoute une paire ( (), {}, "" …) autour de la sélection, ou vide avec le curseur dedans. */
export function pair(e: Edit, open: string, close: string): Edit {
  const inside = e.text.slice(e.start, e.end);
  return {
    text: e.text.slice(0, e.start) + open + inside + close + e.text.slice(e.end),
    start: e.start + open.length,
    end: e.end + open.length,
  };
}

function commentMarks(path: string): [string, string] | null {
  if (/\.(json)$/i.test(path)) return null;
  if (/\.(py|sh|bash|zsh|rb|ya?ml|toml|conf|ini|properties|r|pl|mk)$|(^|\/)(\.gitignore|Makefile|Dockerfile|\.env[^/]*)$/i.test(path)) return ["#", ""];
  if (/\.(css)$/i.test(path)) return ["/*", "*/"];
  if (/\.(html?|xml|svg|md|markdown|vue)$/i.test(path)) return ["<!--", "-->"];
  if (/\.sql$/i.test(path)) return ["--", ""];
  return ["//", ""];
}

/** Commente les lignes sélectionnées, ou les décommente si elles le sont toutes. */
export function toggleComment(e: Edit, path: string): Edit {
  const marks = commentMarks(path);
  if (!marks) return e;
  const [open, close] = marks;
  return mapLines(e, (lines) => {
    const used = lines.filter((l) => l.trim());
    if (!used.length) return lines;
    const commented = used.every((l) => l.trim().startsWith(open) && (!close || l.trim().endsWith(close)));
    if (commented) {
      return lines.map((l) => {
        const lead = /^[ \t]*/.exec(l)![0];
        let body = l.slice(lead.length);
        if (!body.startsWith(open)) return l;
        body = body.slice(open.length).replace(/^ /, "");
        if (close) body = body.trimEnd().slice(0, -close.length).replace(/ $/, "");
        return lead + body;
      });
    }
    const margin = Math.min(...used.map((l) => /^[ \t]*/.exec(l)![0].length));
    return lines.map((l) => (l.trim() ? `${l.slice(0, margin)}${open} ${l.slice(margin)}${close ? ` ${close}` : ""}` : l));
  });
}

export function duplicateLines(e: Edit): Edit {
  const [from, to] = block(e);
  const copy = e.text.slice(from, to);
  const shift = copy.length + 1;
  return { text: `${e.text.slice(0, to)}\n${copy}${e.text.slice(to)}`, start: e.start + shift, end: e.end + shift };
}

/**
 * Après « Entrée » : reprend l'indentation, en ajoute une après une ouverture, et place la
 * fermeture sur sa propre ligne. `cursor` : position avant la frappe. null : ne rien changer.
 */
export function autoIndent(before: string, after: string, cursor: number, unit: string, path: string): Edit | null {
  if (after.length !== before.length + 1 || after !== `${before.slice(0, cursor)}\n${before.slice(cursor)}`) return null;
  const head = before.slice(lineStart(before, cursor), cursor);
  const base = /^[ \t]*/.exec(head)![0];
  const code = head.trimEnd();
  const opens = /[{(\[]$/.test(code) || (/\.py$/i.test(path) && code.endsWith(":"));
  const rest = before.slice(cursor);
  const closes = /^[ \t]*[})\]]/.test(rest);
  const added = `\n${base}${opens ? unit : ""}`;
  const tail = opens && closes ? `\n${base}` : "";
  const trimmed = added.length > 1 || tail ? rest.replace(/^[ \t]+/, "") : rest;
  const text = before.slice(0, cursor) + added + tail + trimmed;
  if (text === after) return null;
  const at = cursor + added.length;
  return { text, start: at, end: at };
}

/** Position du premier caractère de la ligne `line` (à partir de 0). */
export function offsetOfLine(text: string, line: number): number {
  let at = 0;
  for (let i = 0; i < line; i++) {
    const next = text.indexOf("\n", at);
    if (next < 0) return text.length;
    at = next + 1;
  }
  return at;
}

// ─── Annuler / rétablir ───────────────────────────────────────────────────────

const HISTORY_CHARS = 4_000_000;

export class History {
  past: Edit[] = [];
  future: Edit[] = [];
  private typedAt = 0;

  /** `state` : l'état AVANT la modification. Les frappes rapprochées comptent pour une. */
  record(state: Edit, now: number, typing: boolean) {
    if (!(typing && this.past.length && now - this.typedAt < 700)) this.past.push(state);
    this.typedAt = typing ? now : 0;
    this.future = [];
    let size = this.past.reduce((n, e) => n + e.text.length, 0);
    while (this.past.length > 1 && (size > HISTORY_CHARS || this.past.length > 200)) size -= this.past.shift()!.text.length;
  }

  undo(current: Edit): Edit | null {
    const previous = this.past.pop();
    if (!previous) return null;
    this.future.push(current);
    this.typedAt = 0;
    return previous;
  }

  redo(current: Edit): Edit | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(current);
    this.typedAt = 0;
    return next;
  }
}
