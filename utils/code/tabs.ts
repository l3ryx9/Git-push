/**
 * Onglets de l'éditeur, par dépôt. Les saisies non enregistrées sont gardées en mémoire
 * tant que l'application reste ouverte.
 */
export const MAX_TABS = 6;

export type Draft = { text: string; original: string; disk: string | null };
type Tab = { path: string; draft?: Draft };

const repos = new Map<string, Tab[]>();
const list = (repo: string) => repos.get(repo) ?? repos.set(repo, []).get(repo)!;

export const openPaths = (repo: string): string[] => list(repo).map((t) => t.path);

/** Ouvre un onglet. Au-delà de la limite, le plus ancien SANS saisie en attente est fermé. */
export function openTab(repo: string, path: string) {
  const tabs = list(repo);
  if (tabs.some((t) => t.path === path)) return;
  tabs.push({ path });
  while (tabs.length > MAX_TABS) {
    const i = tabs.findIndex((t) => !t.draft && t.path !== path);
    if (i < 0) break;
    tabs.splice(i, 1);
  }
}

export function closeTab(repo: string, path: string) {
  repos.set(repo, list(repo).filter((t) => t.path !== path));
}

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** Fichier ou dossier renommé : les onglets (et leurs saisies) le suivent. */
export function moveTabs(repo: string, from: string, to: string) {
  for (const tab of list(repo)) if (under(tab.path, from)) tab.path = to + tab.path.slice(from.length);
}

/** Fichier ou dossier supprimé. */
export function closeUnder(repo: string, path: string) {
  repos.set(repo, list(repo).filter((t) => !under(t.path, path)));
}

export const getDraft = (repo: string, path: string): Draft | undefined => list(repo).find((t) => t.path === path)?.draft;

export function setDraft(repo: string, path: string, draft: Draft | null) {
  const tab = list(repo).find((t) => t.path === path);
  if (tab) tab.draft = draft ?? undefined;
}
