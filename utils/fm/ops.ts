/**
 * Opérations qui écrivent : verrou des dépôts concernés (pas de synchro au milieu d'une
 * copie), puis état Git à recalculer et onglets de l'éditeur à jour.
 */
import { closeUnder, moveTabs } from "@/utils/code/tabs";
import { markWritten } from "@/utils/git/fs";
import { runExclusive } from "@/utils/git/sync";
import { isTerminalBusy } from "@/utils/terminal/busy";

import { isWithin, repoFolderOf, reposTouched, type Places } from "./model";

async function locked<T>(ids: string[], fn: () => Promise<T>): Promise<T> {
  if (!ids.length) return fn();
  const [first, ...rest] = ids;
  return runExclusive(first, () => locked(rest, fn));
}

export async function writing<T>(paths: string[], places: Places, fn: () => Promise<T>): Promise<T> {
  const ids = reposTouched(paths, places);
  if (ids.some(isTerminalBusy)) throw Object.assign(new Error("TerminalBusy"), { code: "TerminalBusy" });
  try {
    return await locked(ids, fn);
  } finally {
    for (const path of paths) if (isWithin(path, places.reposPath)) markWritten(path);
  }
}

/** Dépôt et chemin relatif d'un élément, ou null s'il n'est pas dans un dépôt. */
export function inRepo(path: string, places: Places): { id: string; rel: string } | null {
  const folder = repoFolderOf(path, places.reposPath);
  const repo = places.repos.find((r) => r.folder === folder);
  return repo ? { id: repo.id, rel: path.slice(places.reposPath.length + repo.folder.length + 2) } : null;
}

/** Les onglets ouverts sur un fichier supprimé ou renommé suivent. */
export function forgetTabs(path: string, places: Places) {
  const at = inRepo(path, places);
  if (at?.rel) closeUnder(at.id, at.rel);
}

export function renameTabs(from: string, to: string, places: Places) {
  const a = inRepo(from, places);
  const b = inRepo(to, places);
  if (a?.rel && b?.rel && a.id === b.id) moveTabs(a.id, a.rel, b.rel);
}
