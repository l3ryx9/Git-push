/**
 * Règles de protection des données, sans aucune dépendance (testées par `npm test`,
 * tests/safety.test.mjs) : bit exécutable, écritures de l'état Git, suppressions
 * massives, chevauchement de changements avant synchronisation.
 */

export const MODE_FILE = 0o100644;
export const MODE_EXEC = 0o100755;

/**
 * Android n'expose pas le bit « exécutable » : après `git add`, un script (gradlew…)
 * repasse en 100644. Vrai quand le parent était exécutable et que l'index ne l'est plus.
 */
export function lostExecutableBit(parentMode: number, stagedMode: number): boolean {
  return parentMode === MODE_EXEC && stagedMode === MODE_FILE;
}

/** Fichiers d'état du dépôt : les corrompre ou les lire « vides » peut détruire du travail. */
export function isGitStatePath(path: string): boolean {
  return /\/\.git\/(?:index|HEAD|config|packed-refs|shallow|refs\/.+)$/.test(path);
}

/** Dossier `.git` d'un chemin interne au dépôt (pour y placer un fichier temporaire), sinon null. */
export function gitDirOf(path: string): string | null {
  const i = path.lastIndexOf("/.git/");
  return i < 0 ? null : path.slice(0, i + 5);
}

/**
 * Une synchronisation AUTOMATIQUE qui supprimerait (presque) tous les fichiers suivis est
 * suspecte (dossier vidé, stockage illisible…) : elle doit être confirmée à la main.
 */
export function isMassDeletion(tracked: number, deleted: number): boolean {
  if (deleted <= 0 || tracked <= 0) return false;
  if (tracked >= 3 && deleted >= tracked) return true;
  return tracked >= 20 && deleted / tracked >= 0.9;
}

/** Chemins modifiés des deux côtés : ce sont les conflits possibles avant de synchroniser. */
export function overlapPaths(local: readonly string[], remote: readonly string[]): string[] {
  const theirs = new Set(remote);
  return Array.from(new Set(local.filter((p) => theirs.has(p)))).sort((a, b) => a.localeCompare(b));
}

/**
 * Le décompte avance/retard s'arrête à `depth` commits : quand toute la fenêtre lue est
 * « nouvelle », le vrai nombre est au moins égal (affiché « 150+ »).
 */
export function isCappedCount(count: number, read: number, depth: number): boolean {
  return read >= depth && count >= read;
}

export function formatCount(n: number, capped?: boolean): string {
  if (n < 0) return "?";
  return capped ? `${n}+` : String(n);
}

/**
 * Regex susceptibles de figer le téléphone (retour arrière exponentiel) : quantificateur
 * appliqué à un groupe qui contient lui-même un quantificateur ou une alternative, ex. (a+)+.
 */
export function isRiskyRegex(source: string): boolean {
  if (source.length > 200) return true;
  const stack: boolean[] = [];
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "(") stack.push(false);
    else if (c === ")") {
      const variable = stack.pop() ?? false;
      const next = source[i + 1];
      const repeated = next === "*" || next === "+" || (next === "{" && /^\{\d*,\d*\}/.test(source.slice(i + 1)));
      if (variable && repeated) return true;
      if ((variable || repeated) && stack.length) stack[stack.length - 1] = true;
    } else if ((c === "*" || c === "+" || c === "|" || c === "{") && stack.length) {
      stack[stack.length - 1] = true;
    }
  }
  return false;
}

/**
 * http:// vers une machine publique : un jeton y circulerait en clair.
 * Même définition du réseau local que `isPrivateHost` (LAN, VPN).
 */
export function isCleartextPublic(url: string): boolean {
  const m = /^http:\/\/(?:[^@/]+@)?([^/:?#]+)/i.exec(url.trim());
  if (!m) return false;
  const h = m[1].toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".ts.net")) return false;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!ip) return true;
  const a = Number(ip[1]);
  const b = Number(ip[2]);
  return !(a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127));
}

/** Nom de tag ou de branche accepté par Git (sous-ensemble de `git check-ref-format`). */
export function isValidRefName(name: string): boolean {
  if (!name || name === "@" || name.length > 200) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name) || name.includes("..") || name.includes("@{") || name.includes("//")) return false;
  if (/^[-/.]/.test(name) || /[/.]$/.test(name)) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

// ─── Journal des synchronisations ─────────────────────────────────────────────

export interface SyncLogEntry {
  repo: string;
  at: number;
  ok: boolean;
  reason: string;
  committed?: number;
  pulled?: string;
  pushed?: boolean;
  error?: string;
}

/** Ajoute l'entrée en tête et ne garde que `perRepo` entrées pour chaque dépôt. */
export function appendSyncEntry(list: readonly SyncLogEntry[], entry: SyncLogEntry, perRepo = 30): SyncLogEntry[] {
  const counts = new Map<string, number>();
  return [entry, ...list].filter((e) => {
    const n = (counts.get(e.repo) ?? 0) + 1;
    counts.set(e.repo, n);
    return n <= perRepo;
  });
}
