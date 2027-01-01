/**
 * Recherche de dépôts sur github.com dans une WebView : adresse à ouvrir et reconnaissance
 * de la page affichée. Aucune dépendance, pour être testé sur Node. Les adresses sont
 * découpées à la main : `URL.hostname` n'est pas fiable partout dans React Native.
 */

// Après le nom d'hôte, seul « / », « ? », « # » ou la fin : « github.com@autre.site » est refusé.
const GITHUB = /^https:\/\/(?:www\.)?github\.com(?::443)?(\/[^?#]*)?(?:[?#]|$)/i;

/** Premiers segments qui sont des pages de GitHub, pas des comptes. */
const RESERVED = new Set(
  (
    "about account apps assets codespaces collections community contact copilot customer-stories dashboard " +
    "discussions edu education enterprise events explore features gist images issues join login logout " +
    "marketplace mobile new newsletter nonprofit notifications open-source organizations orgs partners " +
    "password_reset premium-support press pricing privacy pulls readme resources search security session " +
    "sessions settings signup site solutions sponsors stars support team terms topics trending users " +
    "watching why-github"
  ).split(" ")
);

export function isGitHubUrl(url: string): boolean {
  return GITHUB.test(url);
}

export type SearchSort = "" | "stars" | "updated";

/** Filtres de la recherche, traduits en qualificateurs de la recherche GitHub. */
export interface SearchFilters {
  /** "" : pertinence. */
  sort: SearchSort;
  /** "" : tous les langages. */
  language: string;
  /** 0 : sans minimum. */
  stars: number;
  /** Mis à jour depuis ce nombre de jours ; 0 : toute date. */
  days: number;
  /** Identifiant de licence GitHub ; "" : toutes. */
  license: string;
  /** Inclure les forks. */
  forks: boolean;
  /** Masquer les dépôts archivés. */
  activeOnly: boolean;
}

export const NO_FILTERS: SearchFilters = { sort: "", language: "", stars: 0, days: 0, license: "", forks: false, activeOnly: false };

export const LANGUAGES = ["Kotlin", "Java", "JavaScript", "TypeScript", "Python", "C", "C++", "C#", "Go", "Rust", "Swift", "Dart", "PHP", "Ruby", "Shell", "HTML"];

export const LICENSES = [
  { value: "mit", label: "MIT" },
  { value: "apache-2.0", label: "Apache 2.0" },
  { value: "gpl-3.0", label: "GPL 3.0" },
  { value: "bsd-3-clause", label: "BSD 3" },
  { value: "mpl-2.0", label: "MPL 2.0" },
];

/** Ce que les filtres ajoutent aux mots cherchés (le tri n'en fait pas partie). */
export function filterQualifiers(f: SearchFilters, now = Date.now()): string[] {
  const out: string[] = [];
  if (f.language) out.push(`language:${f.language.toLowerCase()}`);
  if (f.stars > 0) out.push(`stars:>=${f.stars}`);
  if (f.days > 0) out.push(`pushed:>=${new Date(now - f.days * 86_400_000).toISOString().slice(0, 10)}`);
  if (f.license) out.push(`license:${f.license}`);
  if (f.forks) out.push("fork:true");
  if (f.activeOnly) out.push("archived:false");
  return out;
}

/** Ce que la barre de recherche ouvre : une adresse github.com collée telle quelle, sinon la recherche. */
export function searchAddress(input: string, filters: SearchFilters = NO_FILTERS, now = Date.now()): string {
  const text = input.trim();
  if (isGitHubUrl(text)) return text;
  const q = [text, ...filterQualifiers(filters, now)].filter(Boolean).join(" ");
  const sort = filters.sort ? `&s=${filters.sort}&o=desc` : "";
  return `https://github.com/search?q=${encodeURIComponent(q)}&type=repositories${sort}`;
}

/** Mots cherchés quand l'adresse est la page de résultats de github.com, sinon `null`. */
export function searchTerms(url: string): string | null {
  if (GITHUB.exec(url)?.[1]?.replace(/\/$/, "") !== "/search") return null;
  const raw = /[?&]q=([^&#]*)/.exec(url)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw.replace(/\+/g, " ")).trim() || null;
  } catch {
    return null; // Suite « % » invalide : l'adresse reste affichée telle quelle.
  }
}

/** Les mots cherchés sans les qualificateurs des filtres (déjà affichés à part) ; peut être vide. */
export function searchWords(terms: string): string {
  return terms
    .split(/\s+/)
    .filter((w) => !/^(language|stars|pushed|license|fork|archived):/i.test(w))
    .join(" ");
}

/** Dépôt affiché par cette adresse (page d'accueil, fichiers, issues…), ou `null`. */
export function repoFromUrl(url: string): { owner: string; name: string; cloneUrl: string } | null {
  const match = GITHUB.exec(url);
  if (!match) return null;
  const [owner, segment] = (match[1] ?? "").split("/").filter(Boolean);
  if (!owner || !segment || RESERVED.has(owner.toLowerCase())) return null;
  const name = segment.replace(/\.git$/i, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") return null;
  return { owner, name, cloneUrl: `https://github.com/${owner}/${name}.git` };
}
