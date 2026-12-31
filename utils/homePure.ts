/**
 * Logique pure de la page d'accueil (aucune dépendance React / Expo) :
 * choix du dépôt visé par un raccourci, favoris, activité récente.
 * Testée par `npm test` (tests/home.test.mjs).
 */

export interface RepoLike {
  id: string;
  name: string;
  branch?: string;
  createdAt?: number;
  favorite?: boolean;
  lastOpenedAt?: number;
  pendingRetry?: boolean;
  merge?: { conflicts: string[]; resolved: string[] } | null;
  lastSync?: { at: number; ok: boolean; reason?: string; error?: string };
}

export type SyncState = "conflict" | "failed" | "waiting" | "never" | "ok";

/** Nombre de fichiers encore en conflit pour un dépôt (0 si aucune fusion en cours). */
export function conflictCount(c: RepoLike): number {
  if (!c.merge) return 0;
  return c.merge.conflicts.filter((p) => !c.merge!.resolved.includes(p)).length;
}

/** État de synchronisation affiché sur les cartes (priorité : conflit > échec > hors ligne > jamais > ok). */
export function syncState(c: RepoLike): SyncState {
  if (c.merge) return "conflict";
  if (c.lastSync && !c.lastSync.ok) return "failed";
  if (c.pendingRetry) return "waiting";
  if (!c.lastSync) return "never";
  return "ok";
}

/** Dépôts ouverts récemment (du plus récent au plus ancien) ; ceux jamais ouverts sont ignorés. */
export function recentRepos<T extends RepoLike>(list: T[], limit = 6): T[] {
  return list
    .filter((c) => typeof c.lastOpenedAt === "number")
    .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
    .slice(0, limit);
}

/** Dépôts favoris, triés par nom. */
export function favoriteRepos<T extends RepoLike>(list: T[]): T[] {
  return list.filter((c) => c.favorite).sort((a, b) => a.name.localeCompare(b.name));
}

export interface RecentOp {
  id: string;
  name: string;
  at: number;
  ok: boolean;
  reason?: string;
}

/** Dernières synchronisations réellement effectuées, toutes sources confondues. */
export function recentOps(list: RepoLike[], limit = 4): RecentOp[] {
  return list
    .filter((c) => !!c.lastSync)
    .map((c) => ({ id: c.id, name: c.name, at: c.lastSync!.at, ok: c.lastSync!.ok, reason: c.lastSync!.reason }))
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
}

export type RepoTarget =
  | { kind: "none" }
  | { kind: "direct"; id: string }
  | { kind: "choose"; ids: string[] };

/**
 * Quel dépôt un raccourci doit-il ouvrir ?
 * - aucun dépôt cloné → « none » (on guide vers le clonage) ;
 * - un seul → ouverture directe ;
 * - plusieurs → l'utilisateur choisit.
 * `needConflicts` : pour le raccourci « Conflits », on ne propose que les dépôts réellement en conflit s'il y en a.
 */
export function resolveRepoTarget(list: RepoLike[], needConflicts = false): RepoTarget {
  if (!list.length) return { kind: "none" };
  const pool = needConflicts && list.some((c) => c.merge) ? list.filter((c) => c.merge) : list;
  if (pool.length === 1) return { kind: "direct", id: pool[0].id };
  return { kind: "choose", ids: pool.map((c) => c.id) };
}

/** Throttle : ne réécrit « dernière ouverture » que si la valeur a plus d'une minute. */
export function shouldTouchOpened(c: RepoLike, now: number): boolean {
  return !c.lastOpenedAt || now - c.lastOpenedAt > 60_000;
}

// ─── Tableau de bord ──────────────────────────────────────────────────────────

export interface RepoStat {
  /** Fichiers modifiés non commités. */
  files: number;
  ahead: number;
  behind: number;
  /** La branche existe-t-elle sur le serveur ? */
  upstream: boolean;
}

export type RepoAlert = "conflict" | "failed" | "offline" | "behind";

/** Ce qui demande l'attention de l'utilisateur, du plus grave au moins grave. */
export function repoAlerts(c: RepoLike, stat?: RepoStat): RepoAlert[] {
  const out: RepoAlert[] = [];
  if (c.merge) out.push("conflict");
  else if (c.lastSync && !c.lastSync.ok) out.push("failed");
  if (c.pendingRetry) out.push("offline");
  if (stat && stat.behind !== 0) out.push("behind");
  return out;
}

export function dashboardTotals(list: RepoLike[], stats: Record<string, RepoStat | undefined>) {
  let files = 0;
  let ahead = 0;
  let alerts = 0;
  for (const c of list) {
    const s = stats[c.id];
    files += s?.files ?? 0;
    // -1 = branche jamais envoyée : nombre inconnu, non compté.
    ahead += Math.max(0, s?.ahead ?? 0);
    if (repoAlerts(c, s).length) alerts++;
  }
  return { repos: list.length, files, ahead, alerts };
}

/** Dépôts à problème d'abord, puis les derniers consultés. */
export function dashboardOrder<T extends RepoLike>(list: T[]): T[] {
  const urgent = (c: T) => (c.merge ? 2 : c.lastSync && !c.lastSync.ok ? 1 : 0);
  return list
    .slice()
    .sort((a, b) => urgent(b) - urgent(a) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || a.name.localeCompare(b.name));
}
