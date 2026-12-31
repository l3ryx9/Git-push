/**
 * Logique pure du terminal : couleurs ANSI, garde-fous avant exécution, complétion.
 * Aucune dépendance React Native : testable avec `npm test`.
 */

export const MAX_OUTPUT = 60_000;
export const MAX_HISTORY = 100;

/** Ajoute à la sortie en gardant la fin, coupée à une ligne entière. */
export function appendOutput(prev: string, chunk: string, max = MAX_OUTPUT): { text: string; cut: boolean } {
  const all = prev + chunk;
  if (all.length <= max) return { text: all, cut: false };
  const from = all.length - max;
  const nl = all.indexOf("\n", from);
  return { text: all.slice(nl >= 0 && nl - from < 2000 ? nl + 1 : from), cut: true };
}

// ─── Couleurs ANSI ────────────────────────────────────────────────────────────

/** color : 0-7 (normales) ou 8-15 (vives) ; undefined = couleur du texte. */
export type Span = { text: string; color?: number; bold?: boolean };

// CSI (dont les couleurs), OSC (titre de fenêtre) et séquences courtes.
// eslint-disable-next-line no-control-regex
const ESCAPE = /\x1b(?:\[([0-9;:?<=>]*)[ -/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])?/g;

function applySgr(params: string, style: { color?: number; bold?: boolean }) {
  const codes = params.split(/[;:]/).map((n) => Number(n || 0));
  for (let i = 0; i < codes.length; i++) {
    const n = codes[i];
    if (n === 0) {
      style.color = undefined;
      style.bold = undefined;
    } else if (n === 1) style.bold = true;
    else if (n === 22) style.bold = undefined;
    else if (n === 39) style.color = undefined;
    else if (n >= 30 && n <= 37) style.color = n - 30;
    else if (n >= 90 && n <= 97) style.color = n - 90 + 8;
    else if (n === 38 || n === 48) {
      // Couleurs étendues : 5;n (seules les 16 premières sont rendues) ou 2;r;g;b.
      if (codes[i + 1] === 5) {
        if (n === 38 && codes[i + 2] < 16) style.color = codes[i + 2];
        i += 2;
      } else if (codes[i + 1] === 2) i += 4;
    }
  }
}

/** Retour chariot seul (barres de progression) : la suite remplace la ligne. */
function overwrite(line: string): string {
  if (!line.includes("\r")) return line;
  const parts = line.split("\r").filter((p) => p !== "");
  return parts.length ? parts[parts.length - 1] : "";
}

/** Découpe la sortie en lignes de fragments colorés ; les autres séquences sont retirées. */
export function ansiLines(output: string, maxLines = 400): Span[][] {
  const style: { color?: number; bold?: boolean } = {};
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const first = Math.max(0, lines.length - maxLines);
  const result: Span[][] = [];
  lines.forEach((raw, index) => {
    const line = overwrite(raw);
    const spans: Span[] = [];
    let last = 0;
    const push = (to: number) => {
      // eslint-disable-next-line no-control-regex
      const text = line.slice(last, to).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
      if (text) spans.push({ text, ...(style.color !== undefined ? { color: style.color } : {}), ...(style.bold ? { bold: true } : {}) });
    };
    for (const m of line.matchAll(ESCAPE)) {
      push(m.index ?? 0);
      last = (m.index ?? 0) + m[0].length;
      if (m[2] === "m") applySgr(m[1] ?? "", style);
    }
    push(line.length);
    if (index >= first) result.push(spans);
  });
  return result;
}

export function plainText(output: string): string {
  return ansiLines(output, Number.MAX_SAFE_INTEGER)
    .map((l) => l.map((s) => s.text).join(""))
    .join("\n");
}

// ─── Chemins ──────────────────────────────────────────────────────────────────

/** Normalise un chemin POSIX absolu (« . », « .. », « / » répétés). */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

export function isInside(path: string, root: string): boolean {
  const p = normalizePath(path);
  const r = normalizePath(root);
  return p === r || p.startsWith(r + "/");
}

/** Dossier courant affiché : relatif au dépôt quand on est dedans. */
export function shortCwd(cwd: string, repoDir: string, repoName: string): string {
  if (!isInside(cwd, repoDir)) return normalizePath(cwd);
  return repoName + normalizePath(cwd).slice(normalizePath(repoDir).length);
}

// ─── Garde-fous avant exécution ───────────────────────────────────────────────

export type Risk = "delete" | "gitdir" | "script" | "outside" | "install" | "history";

const INSTALL =
  /\b(?:(?:npm|pnpm|yarn)\s+(?:[^\s;&|]+\s+)*?(?:i|install|ci|add|exec|update|create|init)(?=$|[\s;&|])|npx\s|pip[\d.]*\s+(?:[^\s;&|]+\s+)*?install\b|python[\d.]*\s+-m\s+pip\s+(?:[^\s;&|]+\s+)*?install\b)/;

// Commandes git qui peuvent faire perdre un travail ou réécrire ce qui est déjà publié.
const HISTORY =
  /\bgit\b[^\n;|&]*?\s(?:reset\b[^\n;|&]*--hard|clean\b[^\n;|&]*\s-[a-zA-Z]*f|checkout\b[^\n;|&]*\s(?:--(?=\s|$)|\.(?=\s|$)|-f\b)|restore\b|switch\b[^\n;|&]*\s(?:-f\b|--discard-changes)|push\b[^\n;|&]*\s(?:-f\b|--force|--delete|--mirror)|branch\b[^\n;|&]*\s-D\b|stash\s+(?:drop|clear)|rebase\b|filter-branch\b|reflog\s+(?:expire|delete)|commit\b[^\n;|&]*--amend)/;

const BEFORE = "(?:^|[\\s;&|(){}`'\"=/\\\\])";
const AFTER = "(?=$|[\\s;&|(){}`'\"<>\\\\])";

/**
 * Signale les commandes à confirmer. C'est un garde-fou contre les erreurs, PAS une
 * protection : un shell peut toujours écrire une commande de façon détournée.
 */
export function riskOf(command: string, repoDir: string, cwd: string): Risk[] {
  const risks = new Set<Risk>();
  if (new RegExp(`${BEFORE}(?:rm|rmdir|unlink|shred|truncate|dd|wipe)${AFTER}`).test(command) || /\bfind\b[^\n;|&]*\s-delete\b/.test(command)) {
    risks.add("delete");
  }
  if (new RegExp(`(?:^|[\\s;&|(='"/])\\.git${"(?=$|[/\\s;&|)'\"<>*])"}`).test(command)) risks.add("gitdir");
  // Un script (souvent venu du dépôt) s'exécute avec tous les droits de l'application.
  if (/(?:^|[;&|\n(]\s*)(?:(?:sh|bash|mksh)\s+(?!-c\b)[^\s;&|]|source\s+\S|\.\s+\S)/.test(command.trim()) || /\|\s*(?:sh|bash|mksh)\b/.test(command)) {
    risks.add("script");
  }
  if (INSTALL.test(command)) risks.add("install");
  if (HISTORY.test(command)) risks.add("history");
  for (const word of command.split(/[\s;&|()<>`'"=]+/)) {
    if (!word) continue;
    if (/^(\/(data|storage|sdcard|mnt)(\/|$)|~|\$\{?HOME\b)/.test(word)) {
      if (!word.startsWith("/") || !isInside(word, repoDir)) risks.add("outside");
    } else if (/(^|\/)\.\.(\/|$)/.test(word) && !word.startsWith("/")) {
      if (!isInside(`${cwd}/${word}`, repoDir)) risks.add("outside");
    }
  }
  return [...risks];
}

// ─── Complétion ───────────────────────────────────────────────────────────────

export type Completion = {
  /** Début de la ligne à conserver tel quel. */
  head: string;
  /** Partie du mot avant le dernier « / » (vide sinon). */
  folder: string;
  prefix: string;
  /** Vrai pour le premier mot d'une commande, sans « / ». */
  command: boolean;
};

/** Mot à compléter, en fin de ligne. */
export function completionTarget(input: string): Completion {
  const match = /(?:\\.|[^\s;&|()<>])*$/.exec(input);
  const word = (match?.[0] ?? "").replace(/\\(.)/g, "$1");
  const head = input.slice(0, input.length - (match?.[0].length ?? 0));
  const slash = word.lastIndexOf("/");
  const command = slash < 0 && /(^|[;&|(])\s*$/.test(head);
  return { head, folder: slash >= 0 ? word.slice(0, slash + 1) : "", prefix: word.slice(slash + 1), command };
}

/** Dossier à lister pour compléter un chemin. */
export function completionDir(c: Completion, cwd: string): string {
  return normalizePath(c.folder.startsWith("/") ? c.folder : `${cwd}/${c.folder}`);
}

const escapeWord = (w: string) => w.replace(/([\s;&|()<>'"`$\\*?#!\[\]{}~])/g, "\\$1");

/** candidates : noms possibles ; ceux des dossiers finissent par « / ». */
export function complete(c: Completion, candidates: string[]): { value: string; choices: string[] } {
  const choices = [...new Set(candidates.filter((n) => n.startsWith(c.prefix) && (c.prefix.startsWith(".") || !n.startsWith("."))))].sort();
  const current = c.head + escapeWord(c.folder + c.prefix);
  if (!choices.length) return { value: current, choices: [] };
  if (choices.length === 1) {
    const only = choices[0];
    const dir = only.endsWith("/");
    const name = dir ? only.slice(0, -1) : only;
    return { value: c.head + escapeWord(c.folder + name) + (dir ? "/" : " "), choices: [] };
  }
  let common = choices[0];
  for (const n of choices) while (!n.startsWith(common)) common = common.slice(0, -1);
  return { value: c.head + escapeWord(c.folder + common), choices };
}
